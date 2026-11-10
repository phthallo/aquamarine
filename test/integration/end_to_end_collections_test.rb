require "test_helper"

# End-to-end encrypted extension collections and tokens that carry their
# keys. The device side (what clients/app/src/collection_crypto.ts does) is
# played here with OpenSSL; test/models/collection_crypto_test.rb and
# clients/app/test/collection_crypto.test.ts prove the two read each
# other's bytes.
class EndToEndCollectionsTest < ActionDispatch::IntegrationTest
  MANIFESTS = %w[recipes people].index_with { |id| JSON.parse(Rails.root.join("community/#{id}/manifest.json").read) }.freeze
  BREAD = { "name" => "Banana nut bread", "steps" => [ { "instruction" => "mash the bananas" } ] }.freeze

  # A key holder as a device sees it: a P-256 key pair.
  class Holder
    attr_reader :pkey

    def initialize
      @pkey = OpenSSL::PKey::EC.generate("prime256v1")
    end

    def public_key
      CollectionCrypto.encode(@pkey.public_to_der)
    end

    def wrap(collection_key, extension_id, collection, version)
      ephemeral = OpenSSL::PKey::EC.generate("prime256v1")
      kek = CollectionCrypto.hkdf(ephemeral.derive(@pkey), salt: ephemeral.public_to_der, info: "#{CollectionCrypto::WRAP_INFO}|#{public_key}")
      aad = CollectionCrypto.grant_aad(public_key: public_key, extension_id: extension_id, collection: collection, key_version: version)
      { "extension_id" => extension_id, "collection" => collection, "key_version" => version,
        "ephemeral_public_key" => CollectionCrypto.encode(ephemeral.public_to_der), "wrapped_key" => CollectionCrypto.encrypt(kek, collection_key, aad) }
    end
  end

  setup do
    TokenThrottle.reset!
    @identity, @user, @account = create_workspace("e2e@example.com")
    @app_session = @identity.sessions.create!(kind: "device", name: "Desktop")
    @desktop = { "Authorization" => "Bearer #{@app_session.token}", "X-Aquamarine-Account" => @account.id, "Content-Type" => "application/json", "Accept" => "application/json" }
    MANIFESTS.each_value do |m|
      put "/api/v1/extensions/#{m['id']}", params: m.slice("name", "version", "collections", "tools").to_json, headers: @desktop
      assert_response :success
    end
    @device = Holder.new
    put "/api/v1/collection_keys/device", params: { public_key: @device.public_key }.to_json, headers: @desktop
    assert_response :success
    @keys = {}
  end

  test "a device registers its public key once, and sending the same key again succeeds" do
    put "/api/v1/collection_keys/device", params: { public_key: @device.public_key }.to_json, headers: @desktop
    assert_response :success
    put "/api/v1/collection_keys/device", params: { public_key: Holder.new.public_key }.to_json, headers: @desktop
    assert_response :conflict
    get "/api/v1/collection_keys", headers: @desktop
    assert_equal @device.public_key, response.parsed_body["public_key"]
  end

  def record_aad(id, collection, version, extension_id: "recipes")
    CollectionCrypto.record_aad(account_id: @account.id, extension_id: extension_id, collection: collection, record_id: id, key_version: version)
  end

  # Re-encrypts every record of a collection under a new key, the way the
  # app enables encryption or re-keys, wrapping the key for `holders`.
  def move_to_new_key(collection, extension_id: "recipes", holders: {}, revoke: [])
    get "/api/v1/extensions/#{extension_id}/records/#{collection}", headers: @desktop
    rows = json
    old_key = @keys[[ extension_id, collection ]]
    version = (@account.extension_installs.find_by!(extension_id: extension_id).key_version(collection) || 0) + 1
    key = SecureRandom.random_bytes(32)
    records = rows.map do |row|
      data = row["data"] || JSON.parse(CollectionCrypto.decrypt(old_key, row["ciphertext"], record_aad(row["id"], collection, row["key_version"], extension_id: extension_id)))
      { id: row["id"], updated_at: row["updated_at"], ciphertext: CollectionCrypto.encrypt(key, data.to_json, record_aad(row["id"], collection, version, extension_id: extension_id)) }
    end
    grants = { @app_session.id => @device }.merge(holders).map { |id, holder| holder.wrap(key, extension_id, collection, version).merge("session_id" => id) }
    put "/api/v1/extensions/#{extension_id}/encryption/#{collection}", headers: @desktop,
      params: { key_version: version, records: records, grants: grants, revoke_session_ids: revoke }.to_json
    @keys[[ extension_id, collection ]] = key if response.successful?
    key
  end

  # Makes a token the way the app does and returns [session, aqm_ token].
  def key_token(collections, scopes: %w[read:extensions write:extensions], expires_at: 30.days.from_now, expect: :created)
    holder = Holder.new
    secret = SecureRandom.random_bytes(32)
    private_key = CollectionCrypto.encrypt(CollectionCrypto.token_key(secret, holder.public_key), holder.pkey.private_to_der, "token|#{holder.public_key}")
    grants = collections.map do |extension_id, collection|
      version = @account.extension_installs.find_by!(extension_id: extension_id).key_version(collection)
      holder.wrap(@keys.fetch([ extension_id, collection ]), extension_id, collection, version)
    end
    post "/api/v1/settings/devices", headers: @desktop, params: { name: "Claude", scopes: scopes, key_token: {
      secret_digest: CollectionCrypto.digest(secret), public_key: holder.public_key, encrypted_private_key: private_key,
      expires_at: expires_at.iso8601, grants: grants } }.to_json
    assert_response expect, response.body
    return unless expect == :created
    session = Session.find(json["id"])
    [ session, session.key_token(CollectionCrypto.encode(secret)), holder ]
  end

  def bearer(token)
    { "Authorization" => "Bearer #{token}", "Content-Type" => "application/json", "Accept" => "application/json" }
  end

  def rpc(token, tool, arguments)
    post "/mcp", params: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: arguments } }.to_json,
      headers: bearer(token).merge("Accept" => "application/json, text/event-stream")
    json["result"]
  end

  def stored_text
    ActiveRecord::Base.connection.select_rows("SELECT data, ciphertext FROM extension_records UNION ALL SELECT arguments::text || summary, coalesce(result::text, '') || coalesce(undo::text, '') FROM ai_actions UNION ALL SELECT transcript::text, coalesce(reply, '') FROM ai_runs").flatten.compact.join("\n")
  end

  test "a token carrying a collection's key reads, searches and writes it while the server stores only ciphertext" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    assert_response :created
    bread_id = json["id"]
    refute rpc(@app_session.token, "recipes_update", { id: bread_id, name: "Banana nut bread", servings: 8 })["isError"]
    assert_includes stored_text, "Banana", "the undo log held the record before encryption"
    AiRun.create!(user: @user, account: @account, prompt: "rename my bread", status: "done", reply: "Renamed Banana nut bread.",
      transcript: [ { "role" => "assistant", "content" => [ { "type" => "tool_use", "name" => "recipes_update", "input" => BREAD } ] } ])
    unrelated = AiRun.create!(user: @user, account: @account, prompt: "plan my day", status: "done", reply: "Done.",
      transcript: [ { "role" => "assistant", "content" => [ { "type" => "tool_use", "name" => "list_tasks", "input" => {} } ] } ])
    move_to_new_key("recipes")
    assert_response :success, response.body
    assert_equal "Done.", unrelated.reload.reply, "a run that never called the collection's tools is kept"
    _, token = key_token([ %w[recipes recipes] ])

    get "/api/v1/extensions/recipes/records/recipes", params: { query: "banana" }, headers: bearer(token)
    assert_response :success
    assert_equal [ "Banana nut bread" ], json.map { _1.dig("data", "name") }

    post "/api/v1/extensions/recipes/records/recipes", params: { data: { name: "Lemon drizzle cake", steps: [ { instruction: "zest" } ] } }.to_json, headers: bearer(token)
    assert_response :created
    post "/api/v1/extensions/recipes/records/recipes", params: { data: { name: "" } }.to_json, headers: bearer(token)
    assert_response :unprocessable_entity, "the schema is still checked under the key"

    result = rpc(token, "recipes_import", { name: "Plum crumble", steps: [ { instruction: "stew the plums" } ] })
    refute result["isError"], result.inspect
    assert AiAction.exists?(account: @account, tool: "recipes_import"), "an MCP write is still recorded, without its contents"
    result = rpc(token, "recipes_list", { query: "plum" })
    assert_includes result["content"].first["text"], "Plum crumble"

    stored = stored_text
    [ "Banana", "Lemon drizzle", "Plum crumble", "plums" ].each { refute_includes stored, _1 }
    assert_equal 3, @account.extension_records.where.not(ciphertext: nil).where(data: nil).count

    # The app's own session gets ciphertext and must encrypt what it sends.
    get "/api/v1/extensions/recipes/records/recipes", headers: @desktop
    assert json.all? { _1["ciphertext"].present? && !_1.key?("data") }
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    assert_response :forbidden
    get "/api/v1/extensions/recipes/records/recipes", params: { query: "banana" }, headers: @desktop
    assert_response :unprocessable_entity
    id = SecureRandom.uuid
    ciphertext = CollectionCrypto.encrypt(@keys[%w[recipes recipes]], BREAD.to_json, record_aad(id, "recipes", 1))
    post "/api/v1/extensions/recipes/records/recipes", params: { id: id, ciphertext: ciphertext, key_version: 1 }.to_json, headers: @desktop
    assert_response :created
    get "/api/v1/extensions/recipes/records/recipes/#{id}", headers: bearer(token)
    assert_equal "Banana nut bread", json.dig("data", "name")
  end

  test "a token cannot use a collection it carries no key for" do
    move_to_new_key("recipes")
    move_to_new_key("people", extension_id: "people")
    _, token = key_token([ %w[recipes recipes] ])

    get "/api/v1/extensions/people/records/people", headers: bearer(token)
    assert_response :forbidden
    post "/api/v1/extensions/people/records/people", params: { data: { name: "Ada" } }.to_json, headers: bearer(token)
    assert_response :forbidden
    assert rpc(token, "people_find", {})["isError"]
    assert rpc(token, "people_add", { name: "Ada" })["isError"]
    assert_empty @account.extension_records.where(extension_id: "people")
    get "/api/v1/extensions/people/records/gifts", headers: bearer(token)
    assert_response :forbidden, "a plain collection is out of reach too"
    assert rpc(token, "people_gifts", {})["isError"]

    # A key wrapped for a token opens only with that token's private key.
    grant = CollectionKey.find_by!(session: Session.find(token[/aqm_(.{36})/, 1]))
    other = Holder.new
    assert_raises(CollectionCrypto::Error, OpenSSL::PKey::PKeyError) do
      CollectionCrypto.unwrap(other.pkey, recipient_public_key: other.public_key, ephemeral_public_key: grant.ephemeral_public_key, wrapped_key: grant.wrapped_key, aad: grant.aad)
    end
  end

  test "a key-carrying token reaches nothing but extension records and MCP" do
    post "/api/v1/extensions/people/records/people", params: { data: { name: "Ada Lovelace" } }.to_json, headers: @desktop
    assert_response :created
    move_to_new_key("recipes")
    _, token = key_token([ %w[recipes recipes] ])

    get "/api/v1/changes", params: { since: 0 }, headers: bearer(token)
    assert_response :forbidden
    refute_includes response.body, "Lovelace"
    get "/accounts", headers: bearer(token)
    assert_response :unauthorized, "web pages do not take key-carrying tokens"

    key_token([ %w[recipes recipes] ], scopes: %w[read:extensions write:settings], expect: :unprocessable_entity)
    assert_match(/scopes must be read:extensions/i, json["error"])
  end

  test "only a holder of the current key can move a collection to a new key, and only a one-member workspace can turn encryption on" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    move_to_new_key("recipes")
    record = @account.extension_records.sole
    stored = record.ciphertext

    keyless = @identity.sessions.create!(kind: "device", name: "Laptop")
    laptop = Holder.new
    headers = @desktop.merge("Authorization" => "Bearer #{keyless.token}")
    put "/api/v1/collection_keys/device", params: { public_key: laptop.public_key }.to_json, headers: headers
    junk = laptop.wrap(SecureRandom.random_bytes(32), "recipes", "recipes", 1).merge("session_id" => keyless.id)
    post "/api/v1/collection_keys", params: { grants: [ junk ] }.to_json, headers: headers
    assert_response :unprocessable_entity, "a session cannot grant itself a key it does not hold"
    token_holder = Holder.new
    post "/api/v1/settings/devices", headers: headers, params: { name: "Spy", scopes: %w[read:extensions], key_token: {
      secret_digest: "0" * 64, public_key: token_holder.public_key, encrypted_private_key: junk["wrapped_key"], expires_at: 30.days.from_now.iso8601,
      grants: [ token_holder.wrap(SecureRandom.random_bytes(32), "recipes", "recipes", 1) ] } }.to_json
    assert_response :unprocessable_entity, "nor make a token holding a key it does not hold"
    key = SecureRandom.random_bytes(32)
    put "/api/v1/extensions/recipes/encryption/recipes", headers: headers, params: {
      key_version: 2, grants: [ laptop.wrap(key, "recipes", "recipes", 2).merge("session_id" => keyless.id) ],
      records: [ { id: record.id, updated_at: record.updated_at.iso8601(3), ciphertext: CollectionCrypto.encrypt(key, "{}", record_aad(record.id, "recipes", 2)) } ]
    }.to_json
    assert_response :unprocessable_entity
    assert_equal stored, record.reload.ciphertext

    _, other, = create_workspace("other@example.com")
    @account.add_member(other, role: :member)
    move_to_new_key("recipes")
    assert_response :success, "a holder can still rotate a leaked key once another member joined"
    move_to_new_key("people", extension_id: "people")
    assert_response :unprocessable_entity
    assert_match "one member", json["error"]
  end

  test "disabling and enabling an extension keeps its collections encrypted" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    move_to_new_key("recipes")
    move_to_new_key("recipes")
    assert_response :success, response.body
    delete "/api/v1/extensions/recipes", headers: @desktop
    assert_response :no_content
    put "/api/v1/extensions/recipes", params: MANIFESTS["recipes"].slice("name", "version", "collections", "tools").to_json, headers: @desktop
    assert_equal({ "recipes" => 2 }, json["encrypted_collections"])
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    assert_response :forbidden, "a plain write next to the ciphertext is still refused"
  end

  test "one device holds keys for the same collection in two workspaces" do
    move_to_new_key("recipes")
    assert_response :success, response.body
    @account = Account.create!(name: "Second", timezone: "UTC", onboarded_at: Time.current)
    @account.add_member(@user, role: :owner)
    @desktop = @desktop.merge("X-Aquamarine-Account" => @account.id)
    put "/api/v1/extensions/recipes", params: MANIFESTS["recipes"].slice("name", "version", "collections", "tools").to_json, headers: @desktop
    move_to_new_key("recipes")
    assert_response :success, response.body
  end

  test "a write checked against a collection's old key state is refused once the collection moved to a new key" do
    install = @account.extension_installs.find_by!(extension_id: "recipes")
    record = @account.extension_records.new(extension_id: "recipes", collection: "recipes", payload: BREAD)
    assert record.valid?
    install.update_column(:encrypted_collections, { "recipes" => 1 })
    assert_raises(ExtensionRecord::Locked) { record.save! }
    assert_equal 0, ExtensionRecord.where(account: @account).count
  end

  test "expired, revoked and plain-token uses of a key-carrying session are refused" do
    move_to_new_key("recipes")
    session, token = key_token([ %w[recipes recipes] ])

    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(session.token)
    assert_response :unauthorized, "the session's plain token must not sign in without the secret"
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token.sub(/.\z/) { _1 == "A" ? "B" : "A" })
    assert_response :unauthorized

    session.update_column(:expires_at, 1.minute.ago)
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token)
    assert_response :unauthorized

    post "/api/v1/settings/devices", headers: @desktop, params: { name: "Forever", scopes: %w[read:extensions], key_token: { secret_digest: "0" * 64 } }.to_json
    assert_response :unprocessable_entity

    session, token = key_token([ %w[recipes recipes] ])
    delete "/api/v1/settings/devices/#{session.id}", headers: @desktop
    assert_response :no_content
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token)
    assert_response :unauthorized
    assert_empty CollectionKey.where(session_id: session.id)
  end

  test "revoke and re-key cuts the revoked token off and keeps the others working" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    move_to_new_key("recipes")
    leaked, leaked_token, = key_token([ %w[recipes recipes] ])
    kept, kept_token, kept_holder = key_token([ %w[recipes recipes] ])

    move_to_new_key("recipes", revoke: [ leaked.id ])
    assert_response :unprocessable_entity, "a remaining token must get the new key"
    assert_match "Claude", json["error"]

    move_to_new_key("recipes", holders: { kept.id => kept_holder }, revoke: [ leaked.id ])
    assert_response :success, response.body
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(leaked_token)
    assert_response :unauthorized
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(kept_token)
    assert_equal [ "Banana nut bread" ], json.map { _1.dig("data", "name") }
    assert_equal [ 2 ], CollectionKey.where(account: @account).distinct.pluck(:key_version)
  end

  test "re-encrypting refuses records that changed since the device read them" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    record = @account.extension_records.sole
    get "/api/v1/extensions/recipes/records/recipes", headers: @desktop
    stale = json
    record.update!(payload: BREAD.merge("name" => "Edited elsewhere"))
    key = SecureRandom.random_bytes(32)
    put "/api/v1/extensions/recipes/encryption/recipes", headers: @desktop, params: {
      key_version: 1, grants: [ @device.wrap(key, "recipes", "recipes", 1).merge("session_id" => @app_session.id) ],
      records: stale.map { { id: _1["id"], updated_at: _1["updated_at"], ciphertext: CollectionCrypto.encrypt(key, _1["data"].to_json, record_aad(_1["id"], "recipes", 1)) } }
    }.to_json
    assert_response :conflict
    assert_equal "Edited elsewhere", record.reload.payload["name"]
    refute @account.extension_installs.find_by!(extension_id: "recipes").encrypted?("recipes")
  end

  test "a key-carrying token never appears in a URL, the log or a response" do
    move_to_new_key("recipes")
    _, token = key_token([ %w[recipes recipes] ])
    secret = token.split(".").last
    log = Rails.root.join("log/test.log")
    start = log.size

    get "/api/v1/extensions/recipes/records/recipes", params: { q: token }
    assert_response :bad_request
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token)
    assert_response :success
    get "/api/v1/extensions/people/records/people", headers: bearer(token)
    assert_response :forbidden
    rpc(token, "people_find", {})
    post "/api/v1/extensions/recipes/records/recipes", params: { data: { bad: true } }.to_json, headers: bearer(token)
    refute_includes response.body, secret

    written = File.binread(log, nil, start)
    refute_includes written, secret
    refute_includes written, token
  end

  test "failed key-token checks from one address are throttled" do
    move_to_new_key("recipes")
    session, token = key_token([ %w[recipes recipes] ])
    wrong = session.key_token(CollectionCrypto.encode(SecureRandom.random_bytes(32)))
    TokenThrottle::LIMIT.times do
      get "/api/v1/extensions/recipes/records/recipes", headers: bearer(wrong)
      assert_response :unauthorized
    end
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token)
    assert_response :too_many_requests
    get "/api/v1/extensions/recipes/records/recipes", headers: @desktop
    assert_response :success, "tokens without keys are not throttled"
  end
end
