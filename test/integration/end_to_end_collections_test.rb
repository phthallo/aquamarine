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

    def seal(secret, aad)
      ephemeral = OpenSSL::PKey::EC.generate("prime256v1")
      kek = CollectionCrypto.hkdf(ephemeral.derive(@pkey), salt: ephemeral.public_to_der, info: "#{CollectionCrypto::WRAP_INFO}|#{public_key}")
      { "ephemeral_public_key" => CollectionCrypto.encode(ephemeral.public_to_der), "wrapped_key" => CollectionCrypto.encrypt(kek, secret, aad) }
    end

    def wrap(collection_key, extension_id, collection, version)
      aad = CollectionCrypto.grant_aad(public_key: public_key, extension_id: extension_id, collection: collection, key_version: version)
      { "extension_id" => extension_id, "collection" => collection, "key_version" => version }.merge(seal(collection_key, aad))
    end
  end

  # A person's identity key as the desktop app keeps it: an ECDH holder,
  # a signing key and a recovery key.
  class Person
    attr_reader :identity, :enc, :signing, :recovery
    attr_accessor :id, :version

    def initialize(identity)
      @identity = identity
      @enc = Holder.new
      @signing = OpenSSL::PKey::EC.generate("prime256v1")
      @recovery = Holder.new
    end

    def sign(message)
      CollectionCrypto.encode(@signing.sign("SHA256", message))
    end

    def signing_public_key
      CollectionCrypto.encode(@signing.public_to_der)
    end

    def key_fields(version, previous: nil)
      message = CollectionCrypto.identity_key_message(identity_id: identity.id, version: version, encryption_public_key: enc.public_key,
        signing_public_key: signing_public_key, recovery_public_key: recovery.public_key)
      fields = { encryption_public_key: enc.public_key, signing_public_key: signing_public_key, recovery_public_key: recovery.public_key, self_signature: sign(message) }
      previous ? fields.merge(rotation_signature: previous.sign("rotate|#{message}")) : fields.merge(recovery_check: "hmac-made-with-the-recovery-code")
    end

    # The key's private halves wrapped to a device, with a certificate.
    def grant(session, holder, version, signing: true)
      aad = ->(part) { CollectionCrypto.identity_grant_aad(public_key: holder.public_key, identity_id: identity.id, version: version, part: part) }
      sealed = holder.seal(enc.pkey.private_to_der, aad.call("encryption"))
      sealed["wrapped_signing_key"] = holder.seal(@signing.private_to_der, aad.call("signing"))["wrapped_key"] if signing
      certificate = sign(CollectionCrypto.device_message(identity_id: identity.id, version: version, session_id: session.id, public_key: holder.public_key, signing: signing))
      sealed.merge("session_id" => session.id, "certificate" => certificate)
    end

    def recovery_grant(version)
      grant = recovery.seal(enc.pkey.private_to_der, "recovery")
      grant.merge("wrapped_signing_key" => recovery.seal(@signing.private_to_der, "recovery")["wrapped_key"])
    end

    # A collection key grant for an identity key, signed by this person.
    def signed(grant, holder_public_key, account_id)
      message = CollectionCrypto.collection_grant_message(account_id: account_id, extension_id: grant["extension_id"], collection: grant["collection"],
        key_version: grant["key_version"], public_key: holder_public_key, ephemeral_public_key: grant["ephemeral_public_key"], wrapped_key: grant["wrapped_key"])
      grant.merge("signature" => sign(message))
    end

    def verify(subject)
      sign(CollectionCrypto.verification_message(identity_id: subject.identity.id, version: subject.version,
        encryption_public_key: subject.enc.public_key, signing_public_key: subject.signing_public_key))
    end
  end

  setup do
    TokenThrottle.reset!
    @identity, @user, @account = create_workspace("e2e@example.com")
    @app_session, @desktop, @device = device_for(@identity, "Desktop")
    MANIFESTS.each_value do |m|
      put "/api/v1/extensions/#{m['id']}", params: m.slice("name", "version", "collections", "tools").to_json, headers: @desktop
      assert_response :success
    end
    @me = set_up_key(@identity, @app_session, @device, @desktop)
    @keys = {}
  end

  # A signed-in device of `identity` with a registered public key.
  def device_for(identity, name, account: @account)
    session = identity.sessions.create!(kind: "device", name: name)
    headers = { "Authorization" => "Bearer #{session.token}", "X-Aquamarine-Account" => account&.id, "Content-Type" => "application/json", "Accept" => "application/json" }.compact
    holder = Holder.new
    put "/api/v1/collection_keys/device", params: { public_key: holder.public_key }.to_json, headers: headers
    assert_response :success
    [ session, headers, holder ]
  end

  def set_up_key(identity, session, holder, headers)
    person = Person.new(identity)
    post "/api/v1/identity_key", headers: headers,
      params: { key: person.key_fields(1), grant: person.grant(session, holder, 1).except("session_id"), recovery_grant: person.recovery_grant(1) }.to_json
    assert_response :created, response.body
    person.id = json["id"]
    person.version = 1
    person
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
  # app enables encryption or re-keys, wrapping the key for the signed-in
  # person's identity key, `people` (identity key id => holder) and
  # `tokens` (session id => holder).
  def move_to_new_key(collection, extension_id: "recipes", people: {}, tokens: {}, member_tokens: [], revoke: [], headers: @desktop)
    core = extension_id == Sealed::CORE
    get(core ? "/api/v1/extensions/#{extension_id}/encryption/#{collection}/records" : "/api/v1/extensions/#{extension_id}/records/#{collection}", headers: @desktop)
    rows = json
    old_key = @keys[[ extension_id, collection ]]
    install = core ? ExtensionInstall.core_for(@account) : @account.extension_installs.find_by!(extension_id: extension_id)
    version = (install.key_version(collection) || 0) + 1
    key = SecureRandom.random_bytes(32)
    records = rows.map do |row|
      # As the desktop does, plain fields of a sealed row join its decrypted ones.
      data = row["ciphertext"] ? (row["data"] || {}).merge(JSON.parse(CollectionCrypto.decrypt(old_key, row["ciphertext"], record_aad(row["id"], collection, row["key_version"], extension_id: extension_id)))) : row["data"]
      { id: row["id"], updated_at: row["updated_at"], ciphertext: CollectionCrypto.encrypt(key, data.to_json, record_aad(row["id"], collection, version, extension_id: extension_id)) }
    end
    grants = { @me.id => @me.enc }.merge(people).map { |id, holder| @me.signed(holder.wrap(key, extension_id, collection, version), holder.public_key, @account.id).merge("identity_key_id" => id) } +
      tokens.map { |id, holder| holder.wrap(key, extension_id, collection, version).merge("session_id" => id) } +
      member_tokens.map { |holder| holder.wrap(key, extension_id, collection, version).merge("token_public_key" => holder.public_key) }
    put "/api/v1/extensions/#{extension_id}/encryption/#{collection}", headers: headers,
      params: { key_version: version, records: records, grants: grants, revoke_session_ids: revoke }.to_json
    @keys[[ extension_id, collection ]] = key if response.successful?
    key
  end

  # Makes a token the way the app does and returns [session, aqm_ token].
  def key_token(collections, scopes: %w[read:extensions write:extensions], expires_at: 30.days.from_now, expect: :created, headers: @desktop, signer: @me)
    holder = Holder.new
    certificate = signer.sign(CollectionCrypto.key_token_message(account_id: @account.id, public_key: holder.public_key))
    secret = SecureRandom.random_bytes(32)
    private_key = CollectionCrypto.encrypt(CollectionCrypto.token_key(secret, holder.public_key), holder.pkey.private_to_der, "token|#{holder.public_key}")
    grants = collections.map do |extension_id, collection|
      version = @account.extension_installs.find_by!(extension_id: extension_id).key_version(collection)
      holder.wrap(@keys.fetch([ extension_id, collection ]), extension_id, collection, version)
    end
    post "/api/v1/settings/devices", headers: headers, params: { name: "Claude", scopes: scopes, key_token: {
      secret_digest: CollectionCrypto.digest(secret), public_key: holder.public_key, encrypted_private_key: private_key,
      expires_at: expires_at.iso8601, certificate: certificate, signer_id: signer.id, grants: grants } }.to_json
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

    # A device keeps its own index of what encrypted records link: it lists
    # every one's id and updated_at, then reads only those it lacks.
    get "/api/v1/extensions/recipes/records/recipes", params: { stamps: 1 }, headers: @desktop
    assert_equal 4, json.size
    assert_equal [ "id", "updated_at" ], json.first.keys
    get "/api/v1/extensions/recipes/records/recipes", params: { ids: "#{id},not-a-uuid" }, headers: @desktop
    assert_equal [ [ id, ciphertext ] ], json.map { [ _1["id"], _1["ciphertext"] ] }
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

  def sealed_aad(id, collection, version)
    record_aad(id, collection, version, extension_id: Sealed::CORE)
  end

  # Turns on end-to-end encryption for pages or calendar events the way the
  # desktop does: every row's fields encrypted under a new key.
  def seal_core(collection, fields)
    get "/api/v1/extensions/#{Sealed::CORE}/encryption/#{collection}/records", headers: @desktop
    assert_response :success
    rows = json
    assert rows.all? { _1["data"].keys.sort == fields.sort }
    key = SecureRandom.random_bytes(32)
    records = rows.map do |row|
      { id: row["id"], updated_at: row["updated_at"], ciphertext: CollectionCrypto.encrypt(key, row["data"].to_json, sealed_aad(row["id"], collection, 1)) }
    end
    grant = @me.signed(@me.enc.wrap(key, Sealed::CORE, collection, 1), @me.enc.public_key, @account.id).merge("identity_key_id" => @me.id)
    put "/api/v1/extensions/#{Sealed::CORE}/encryption/#{collection}", headers: @desktop, params: { key_version: 1, records: records, grants: [ grant ] }.to_json
    assert_response :success, response.body
    @keys[[ Sealed::CORE, collection ]] = key
  end

  def page_text
    ActiveRecord::Base.connection.select_rows("SELECT title || body || array_to_string(link_titles, ',') || array_to_string(aliases, ',') FROM pages UNION ALL SELECT title || coalesce(location, '') || coalesce(meeting_url, '') || record_refs FROM calendar_events").flatten.join("\n") + stored_text
  end

  test "sealed pages: the server stores only ciphertext, a key token reads and writes them, and the app's session cannot write plain text" do
    diary = @account.pages.create!(title: "Diary", body: "---\naliases: [Journal]\n---\nLunch with [[Anna]] #friends")
    anna = @account.pages.create!(title: "Anna")
    refute rpc(@app_session.token, "notes_update", { id: diary.id, body: "---\naliases: [Journal]\n---\nLunch with [[Anna]] #friends, she moved to Oslo" })["isError"]
    seal_core("pages", %w[title body])
    assert_empty diary.reload.linked_pages, "the server keeps no links between sealed pages"
    assert_empty PageLink.where(target_page: diary)
    [ "Oslo", "Diary", "Anna", "Journal" ].each { refute_includes page_text, _1, "titles, links and aliases are sealed or dropped" }

    get "/api/v1/pages/#{diary.id}", headers: @desktop
    assert_nil json["body"]
    assert_nil json["title"]
    assert json["ciphertext"].present?
    patch "/api/v1/pages/#{diary.id}", params: { body: "plain text" }.to_json, headers: @desktop
    assert_response :forbidden
    patch "/api/v1/pages/#{diary.id}", params: { title: "plain title" }.to_json, headers: @desktop
    assert_response :forbidden
    post "/api/v1/pages/#{diary.id}/duplicate", headers: @desktop
    assert_response :forbidden

    # The device seals its edit and sends what it parsed.
    ciphertext = CollectionCrypto.encrypt(@keys[[ Sealed::CORE, "pages" ]], { title: "Diary", body: "Dinner with [[Diary]] #family" }.to_json, sealed_aad(diary.id, "pages", 1))
    patch "/api/v1/pages/#{diary.id}", params: { ciphertext: ciphertext, key_version: 1, title: "Diary" }.to_json, headers: @desktop
    assert_response :bad_request, "a title goes inside the ciphertext"
    patch "/api/v1/pages/#{diary.id}", params: { ciphertext: ciphertext, key_version: 1, links: [ "Diary" ], aliases: [ "Journal" ], tag_names: "family" }.to_json, headers: @desktop
    assert_response :success, response.body
    assert_empty diary.reload.link_titles
    assert_empty diary.aliases
    assert_empty diary.linked_pages
    assert_equal [ "family" ], diary.tags.map(&:name)
    patch "/api/v1/pages/#{diary.id}", params: { ciphertext: ciphertext, key_version: 2 }.to_json, headers: @desktop
    assert_response :unprocessable_entity
    patch "/api/v1/pages/#{diary.id}", params: { ciphertext: ciphertext, key_version: 0 }.to_json, headers: @desktop
    assert_response :forbidden
    assert json["locked"], "a write sealed under an older key is retried after reading the keys, not dropped"

    _, token = key_token([ [ Sealed::CORE, "pages" ] ], scopes: %w[read:notes write:notes write:calendar])
    get "/api/v1/pages/#{diary.id}", headers: bearer(token)
    assert_equal "Dinner with [[Diary]] #family", json["body"]
    assert_equal "Diary", json["title"]
    post "/api/v1/calendar_events", params: { title: "Dinner", starts_at: Time.current.iso8601, ends_at: 1.hour.from_now.iso8601 }.to_json, headers: bearer(token)
    assert_response :forbidden, "a token that reads sealed notes cannot write plain events"
    patch "/api/v1/pages/#{diary.id}", params: { title: "Logbook", body: "Breakfast with [[Anna]] and [@Ada](aquamarine:people/r1)" }.to_json, headers: bearer(token)
    assert_equal "Breakfast with [[Anna]] and [@Ada](aquamarine:people/r1)", json["body"]
    assert_equal "Logbook", json["title"]
    assert_empty diary.reload.record_refs, "a body the server seals keeps its references to itself"
    assert_empty diary.link_titles
    assert_empty diary.linked_pages
    result = rpc(token, "notes_update", { id: diary.id, body: "Brunch in Bergen" })
    refute result["isError"], result.inspect
    assert_includes rpc(token, "notes_get", { id: diary.id })["content"].first["text"], "Bergen"
    get "/api/v1/pages", params: { q: "Bergen" }, headers: @desktop
    assert_empty json, "the server cannot search a sealed body"
    found = rpc(token, "notes_list", { query: "logbook" }).dig("structuredContent", "items")
    assert_equal [ [ diary.id, "Logbook" ] ], found.map { [ _1["id"], _1["title"] ] }, "a key token finds sealed notes by title"
    get "/api/v1/pages/daily", headers: bearer(token)
    assert_response :created
    daily = json["id"]
    get "/api/v1/pages/daily", headers: bearer(token)
    assert_response :ok, "a sealed daily note is found by its decrypted title"
    assert_equal daily, json["id"]
    get "/api/v1/pages/daily", headers: @desktop
    assert_response :forbidden, "without the key the device makes the note itself"

    stored = page_text
    [ "Dinner", "Breakfast", "Bergen", "Logbook" ].each { refute_includes stored, _1 }
    get "/api/v1/settings/export", params: { format: "zip" }, headers: @desktop
    assert_response :forbidden, "a zip of sealed pages would be empty notes"
  end

  test "publishing a sealed page takes the body the device sends, and leaves the page sealed" do
    page = @account.pages.create!(title: "Recipe", body: "secret sauce")
    pantry = @account.pages.create!(title: "Pantry")
    Publication.publish!(pantry, by: @user)
    elsewhere = Account.create!(name: "Elsewhere").pages.create!(title: "Theirs")
    seal_core("pages", %w[title body])
    put "/api/v1/pages/#{page.id}/publication", headers: @desktop, params: { body: "Shared sauce" }.to_json
    assert_response :forbidden, "the title comes with the body"
    post "/api/v1/pages/#{page.id}/publication/check", headers: @desktop,
      params: { title: "Recipe", body: "See [[Pantry]] and [[Theirs]]", link_targets: { "pantry" => pantry.id, "theirs" => elsewhere.id } }.to_json
    assert_response :success
    assert_equal [ [ "Theirs", "missing" ] ], json["items"].map { [ _1["title"], _1["reason"] ] }, "links resolve to the device's ids, and only to this workspace's notes"
    put "/api/v1/pages/#{page.id}/publication", headers: @desktop,
      params: { title: "Sauce", body: "Shared sauce from [[Pantry]]", link_targets: { "pantry" => pantry.id } }.to_json
    assert_response :success, response.body
    assert_equal [ "Sauce", "Shared sauce from [[Pantry]]" ], [ page.reload.publication.title, page.publication.body ]
    assert_equal [ pantry.id ], page.publication.linked_page_ids
    assert_equal [ "", "" ], [ page.title, page.body ]
    refute page.publication.stale?

    publisher = @identity.sessions.create!(kind: "device", name: "Publisher", scopes: %w[read:notes publish:notes])
    put "/api/v1/pages/#{page.id}/publication", headers: bearer(publisher.token).merge("X-Aquamarine-Account" => @account.id), params: { body: "Buy my course" }.to_json
    assert_response :forbidden, "only the person's own app sends a decrypted body"
    assert rpc(publisher.token, "notes_publish", { id: page.id })["isError"], "without the key there is no text to publish"
    assert_equal "Shared sauce from [[Pantry]]", page.publication.reload.body
  end

  test "a page sealed before titles were keeps its title readable until a re-key seals it" do
    page = @account.pages.create!(title: "Old title", body: "old body")
    seal_core("pages", %w[title body])
    # As pages were sealed before: the body alone in the ciphertext, the title plain.
    legacy = CollectionCrypto.encrypt(@keys[[ Sealed::CORE, "pages" ]], { body: "old body" }.to_json, sealed_aad(page.id, "pages", 1))
    page.update_columns(ciphertext: legacy, title: "Old title")
    require Rails.root.join("db/migrate/20261111210000_queue_rekey_for_plain_page_titles").to_s
    ActiveRecord::Migration.suppress_messages { QueueRekeyForPlainPageTitles.new.up }
    get "/api/v1/collection_keys", headers: @desktop
    assert_equal [ { "extension_id" => Sealed::CORE, "collection" => "pages", "reason" => "sealed_fields" } ], json["collections_to_rekey"]

    get "/api/v1/pages/#{page.id}", headers: @desktop
    assert_equal [ "Old title", nil ], [ json["title"], json["body"] ]
    session, token, holder = key_token([ [ Sealed::CORE, "pages" ] ], scopes: %w[read:notes])
    get "/api/v1/pages/#{page.id}", headers: bearer(token)
    assert_equal [ "Old title", "old body" ], [ json["title"], json["body"] ]

    move_to_new_key("pages", extension_id: Sealed::CORE, tokens: { session.id => holder })
    assert_response :success, response.body
    assert_equal "", page.reload.read_attribute(:title)
    refute_includes page_text, "Old title"
    get "/api/v1/collection_keys", headers: @desktop
    assert_empty json["collections_to_rekey"]
    get "/api/v1/pages/#{page.id}", headers: bearer(token)
    assert_equal [ "Old title", "old body" ], [ json["title"], json["body"] ]
  end

  test "sealed calendar events keep their text off the server, and events from Google stay plain" do
    starts = 1.day.from_now.change(hour: 12)
    lunch = @account.calendar_events.create!(title: "Lunch with Anna", location: "Oslo", record_refs: "people/anna-1,recipes/soup-2", starts_at: starts, ends_at: starts + 1.hour)
    google = @account.calendar_events.create!(title: "Standup", source: "google", starts_at: starts, ends_at: starts + 1.hour)
    seal_core("calendar_events", %w[title location meeting_url record_refs])
    assert_equal "Standup", google.reload.title
    assert lunch.reload.sealed?
    offered = Ai::Toolbox.new(@user, @account).tools.map(&:name)
    assert_includes offered, "events_list"
    refute_includes offered, "events_delete", "the in-app assistant holds no key, so undo could not keep the old text sealed"
    assert_includes offered, "events_create", "the app encrypts a new event when the user accepts it"

    id = SecureRandom.uuid
    ciphertext = CollectionCrypto.encrypt(@keys[[ Sealed::CORE, "calendar_events" ]], { title: "Therapy", location: "", meeting_url: "" }.to_json, sealed_aad(id, "calendar_events", 1))
    post "/api/v1/calendar_events", headers: @desktop,
      params: { id: id, ciphertext: ciphertext, key_version: 1, starts_at: starts.iso8601, ends_at: (starts + 1.hour).iso8601 }.to_json
    assert_response :created, response.body
    assert_nil json["title"]
    assert_nil json["record_refs"]
    post "/api/v1/calendar_events", headers: @desktop, params: { title: "Plain", starts_at: starts.iso8601, ends_at: (starts + 1.hour).iso8601 }.to_json
    assert_response :forbidden
    patch "/api/v1/calendar_events/#{id}", headers: @desktop, params: { record_refs: [ "people/anna-1" ] }.to_json
    assert_response :forbidden, "a plain list of linked records would sit next to the ciphertext"
    patch "/api/v1/calendar_events/#{id}", headers: @desktop, params: { ciphertext: ciphertext, key_version: 1, record_refs: [ "people/anna-1" ] }.to_json
    assert_response :bad_request
    get "/api/v1/calendar_events", headers: @desktop, params: { reference: "people/anna-1" }
    assert_not_includes json.map { _1["id"] }, id, "the device finds sealed events' links in its own index"
    get "/api/v1/extensions/aquamarine/encryption/calendar_events/records", headers: @desktop, params: { stamps: 1 }
    assert_includes json.map { _1["id"] }, id
    get "/api/v1/extensions/aquamarine/encryption/calendar_events/records", headers: @desktop, params: { ids: id }
    assert_equal [ ciphertext ], json.map { _1["ciphertext"] }

    @user.update!(ai_enabled: true)
    run = @user.ai_runs.create!(account: @account, prompt: "x", status: "done")
    proposal = run.ai_actions.create!(user: @user, account: @account, tool: "events_create", summary: "Create event",
      arguments: { "title" => "Dentist", "starts_at" => starts.iso8601, "ends_at" => (starts + 1.hour).iso8601 })
    post "/api/v1/ai/actions/#{proposal.id}/apply", headers: @desktop
    assert_response :conflict
    assert_equal "proposed", proposal.reload.status, "an event the app did not encrypt stays proposed"
    event_id = SecureRandom.uuid
    sealed = { id: event_id, key_version: 1, ciphertext: CollectionCrypto.encrypt(@keys[[ Sealed::CORE, "calendar_events" ]],
      { title: "Dentist", location: "", meeting_url: "" }.to_json, sealed_aad(event_id, "calendar_events", 1)) }
    post "/api/v1/ai/actions/#{proposal.id}/apply", headers: @desktop, params: { sealed: sealed }.to_json
    assert_response :success, response.body
    assert_equal "applied", json["status"]
    assert @account.calendar_events.find(event_id).sealed?
    again = run.ai_actions.create!(user: @user, account: @account, tool: "events_create", summary: "Create event",
      arguments: { "title" => "Dentist", "starts_at" => starts.iso8601, "ends_at" => (starts + 1.hour).iso8601 })
    post "/api/v1/ai/actions/#{again.id}/apply", headers: @desktop, params: { sealed: sealed }.to_json
    assert_response :success, response.body
    assert_equal [ "failed", "a record with that id already exists" ], json.values_at("status", "error")

    _, token = key_token([ [ Sealed::CORE, "calendar_events" ] ], scopes: %w[read:calendar write:calendar])
    titles = rpc(token, "events_list", { from: starts.to_date.iso8601, to: (starts.to_date + 1).iso8601 })["content"].first["text"]
    assert_includes titles, "Therapy"
    assert_includes titles, "Lunch with Anna"
    assert_includes titles, "Dentist"
    [ "Therapy", "Lunch with Anna", "Oslo", "Dentist", "anna-1", "soup-2" ].each { refute_includes page_text, _1 }
  end

  test "a key-carrying token reaches nothing but pages, calendar events, extension records and MCP" do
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
    assert_match(/scopes must be from read:extensions/i, json["error"])
  end

  test "a device the account key never approved cannot grant, re-key or make tokens" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    move_to_new_key("recipes")
    record = @account.extension_records.sole
    stored = record.ciphertext

    _, headers, laptop = device_for(@identity, "Laptop")
    get "/api/v1/collection_keys", headers: headers
    assert_empty json["keys"], "an unapproved device gets no wrapped keys"
    junk = laptop.wrap(SecureRandom.random_bytes(32), "recipes", "recipes", 1).merge("identity_key_id" => @me.id)
    post "/api/v1/collection_keys", params: { grants: [ junk ] }.to_json, headers: headers
    assert_response :forbidden, "a session cannot add a key it does not hold"
    token_holder = Holder.new
    post "/api/v1/settings/devices", headers: headers, params: { name: "Spy", scopes: %w[read:extensions], key_token: {
      secret_digest: "0" * 64, public_key: token_holder.public_key, encrypted_private_key: junk["wrapped_key"], expires_at: 30.days.from_now.iso8601,
      grants: [ token_holder.wrap(SecureRandom.random_bytes(32), "recipes", "recipes", 1) ] } }.to_json
    assert_response :forbidden, "nor make a token holding a key it does not hold"
    key = SecureRandom.random_bytes(32)
    put "/api/v1/extensions/recipes/encryption/recipes", headers: headers, params: {
      key_version: 2, grants: [ @me.enc.wrap(key, "recipes", "recipes", 2).merge("identity_key_id" => @me.id) ],
      records: [ { id: record.id, updated_at: record.updated_at.iso8601(3), ciphertext: CollectionCrypto.encrypt(key, "{}", record_aad(record.id, "recipes", 2)) } ]
    }.to_json
    assert_response :unprocessable_entity
    assert_equal stored, record.reload.ciphertext
  end

  test "a device joins the account key only with a certificate from it, and a decrypting device only reads and writes" do
    move_to_new_key("recipes")
    browser, headers, holder = device_for(@identity, "Browser")
    forger = Person.new(@identity)
    post "/api/v1/identity_key/grants", headers: headers, params: { grants: [ forger.grant(browser, holder, 1, signing: false) ] }.to_json
    assert_response :unprocessable_entity, "a certificate from another key is refused"
    assert_match(/certificate/i, json["error"])

    post "/api/v1/identity_key/grants", headers: @desktop, params: { grants: [ @me.grant(browser, holder, 1, signing: false) ] }.to_json
    assert_response :created, response.body
    get "/api/v1/collection_keys", headers: headers
    assert_equal @me.id, json["identity_key_id"]
    grant = json["keys"].sole
    assert_equal @keys[%w[recipes recipes]], CollectionCrypto.unwrap(@me.enc.pkey, recipient_public_key: @me.enc.public_key,
      ephemeral_public_key: grant["ephemeral_public_key"], wrapped_key: grant["wrapped_key"], aad: CollectionKey.find(grant["id"]).aad)

    move_to_new_key("recipes", headers: headers)
    assert_response :unprocessable_entity
    assert_match "desktop device", json["error"]
    post "/api/v1/collection_keys", headers: headers, params: { grants: [ Holder.new.wrap(@keys[%w[recipes recipes]], "recipes", "recipes", 1).merge("identity_key_id" => @me.id) ] }.to_json
    assert_response :forbidden, "nor pass keys on"
    post "/api/v1/settings/devices", headers: headers, params: { name: "Claude", scopes: %w[read:extensions], key_token: { secret_digest: "0" * 64 } }.to_json
    assert_response :forbidden
  end

  test "a new key version needs the previous version's signature and every collection key, and cuts off the devices it leaves out" do
    move_to_new_key("recipes")
    laptop, laptop_headers, laptop_holder = device_for(@identity, "Laptop")
    post "/api/v1/identity_key/grants", headers: @desktop, params: { grants: [ @me.grant(laptop, laptop_holder, 1) ] }.to_json
    assert_response :created
    old_key = IdentityKey.find(@me.id)

    rotated = Person.new(@identity)
    body = ->(previous:, keys: true) {
      { key: rotated.key_fields(2, previous: previous), grants: [ rotated.grant(@app_session, @device, 2) ], recovery_grant: rotated.recovery_grant(2),
        collection_keys: keys ? [ rotated.signed(rotated.enc.wrap(@keys[%w[recipes recipes]], "recipes", "recipes", 1), rotated.enc.public_key, @account.id).merge("account_id" => @account.id) ] : [],
        revoke_session_ids: [ laptop.id ] }.to_json
    }
    put "/api/v1/identity_key/rotate", headers: @desktop, params: body.call(previous: Person.new(@identity))
    assert_response :unprocessable_entity, "a new version signed by some other key is refused"
    put "/api/v1/identity_key/rotate", headers: @desktop, params: body.call(previous: @me, keys: false)
    assert_response :unprocessable_entity, "a new version that drops a collection key is refused"
    assert_match "recipes", json["error"]
    assert_nil old_key.reload.retired_at

    put "/api/v1/identity_key/rotate", headers: @desktop, params: body.call(previous: @me)
    assert_response :success, response.body
    assert old_key.reload.retired_at
    assert_empty old_key.grants
    assert_empty old_key.collection_keys
    refute Session.exists?(laptop.id), "a revoked device is signed out"
    get "/api/v1/collection_keys", headers: laptop_headers
    assert_response :unauthorized
  end

  test "a key made from scratch needs a recovery check, and a reset drops the keys wrapped to the old one" do
    move_to_new_key("recipes")
    _, laptop_headers, = device_for(@identity, "Laptop")
    delete "/api/v1/identity_key", headers: laptop_headers
    assert_response :unprocessable_entity, "a device without the key cannot reset it while one that holds it is signed in"
    assert_nil IdentityKey.find(@me.id).retired_at

    delete "/api/v1/identity_key", headers: @desktop
    assert_response :no_content
    assert_empty CollectionKey.where(identity_key_id: @me.id)

    fresh = Person.new(@identity)
    params = { key: fresh.key_fields(2).except(:recovery_check), grant: fresh.grant(@app_session, @device, 2).except("session_id"), recovery_grant: fresh.recovery_grant(2) }
    post "/api/v1/identity_key", headers: @desktop, params: params.to_json
    assert_response :unprocessable_entity
    post "/api/v1/identity_key", headers: @desktop, params: params.merge(key: fresh.key_fields(2)).to_json
    assert_response :created, response.body
    assert_equal 2, json["version"]
  end

  test "encryption in a shared workspace goes to every member's key, signatures are checked, and a member who leaves loses their keys" do
    other_identity, other, = create_workspace("other@example.com")
    @account.add_member(other, role: :member)
    move_to_new_key("recipes")
    assert_response :unprocessable_entity
    assert_match "must set up an account key", json["error"]

    session, headers, holder = device_for(other_identity, "Their desktop")
    them = set_up_key(other_identity, session, holder, headers)
    move_to_new_key("recipes")
    assert_response :unprocessable_entity, "leaving a member out is refused"
    move_to_new_key("recipes", people: { them.id => them.enc })
    assert_response :success, response.body

    post "/api/v1/identity_key/signatures", headers: @desktop, params: { signatures: [ { subject_id: them.id, signature: Person.new(@identity).verify(them) } ] }.to_json
    assert_response :unprocessable_entity
    post "/api/v1/identity_key/signatures", headers: @desktop, params: { signatures: [ { subject_id: them.id, signature: @me.verify(them) } ] }.to_json
    assert_response :created
    get "/api/v1/identity_key", headers: @desktop
    assert_equal [ them.id ], json["members"].sole["signatures"].map { _1["subject_id"] }

    # Their own key signs over the grant mine made, for their web app.
    grant = CollectionKey.find_by!(identity_key_id: them.id)
    assert_equal @me.id, grant.signer_id
    post "/api/v1/collection_keys/countersign", headers: headers.merge("X-Aquamarine-Account" => @account.id),
      params: { signatures: [ { id: grant.id, signature: @me.sign(grant.message) } ] }.to_json
    assert_response :unprocessable_entity, "a countersignature must be their own"
    post "/api/v1/collection_keys/countersign", headers: headers.merge("X-Aquamarine-Account" => @account.id),
      params: { signatures: [ { id: grant.id, signature: them.sign(grant.message) } ] }.to_json
    assert_response :success, response.body
    assert_equal them.id, grant.reload.signer_id

    @account.memberships.find_by!(user: other).destroy!
    assert_empty CollectionKey.where(identity_key_id: them.id, account: @account)
    get "/api/v1/collection_keys", headers: @desktop
    assert_equal [ { "extension_id" => "recipes", "collection" => "recipes" } ], json["collections_to_rekey"]
    move_to_new_key("recipes")
    assert_response :success, response.body
    get "/api/v1/collection_keys", headers: @desktop
    assert_equal [], json["collections_to_rekey"]
  end

  test "a new key version carries keys of a disabled extension, and is not asked for keys another member signed" do
    other_identity, other, = create_workspace("other@example.com")
    @account.add_member(other, role: :member)
    session, headers, holder = device_for(other_identity, "Their desktop")
    them = set_up_key(other_identity, session, holder, headers)
    move_to_new_key("recipes", people: { them.id => them.enc })
    assert_response :success, response.body

    rotate = ->(person, next_person, session_record, holder_record, request_headers, collection_keys) {
      put "/api/v1/identity_key/rotate", headers: request_headers,
        params: { key: next_person.key_fields(2, previous: person), grants: [ next_person.grant(session_record, holder_record, 2) ],
          recovery_grant: next_person.recovery_grant(2), collection_keys: collection_keys }.to_json
    }
    # Their grant carries my signature, which their devices do not open.
    rotate.call(them, Person.new(other_identity), session, holder, headers, [])
    assert_response :success, response.body

    delete "/api/v1/extensions/recipes", headers: @desktop
    assert_response :no_content
    mine = Person.new(@identity)
    rotate.call(@me, mine, @app_session, @device, @desktop,
      [ mine.signed(mine.enc.wrap(@keys[%w[recipes recipes]], "recipes", "recipes", 1), mine.enc.public_key, @account.id).merge("account_id" => @account.id) ])
    assert_response :success, response.body
  end

  test "a key wrapped to an account key without its granter's signature is refused" do
    move_to_new_key("recipes")
    post "/api/v1/collection_keys", headers: @desktop, params: { grants: [ @me.enc.wrap(@keys[%w[recipes recipes]], "recipes", "recipes", 1).merge("identity_key_id" => @me.id) ] }.to_json
    assert_response :unprocessable_entity
    assert_match(/signature/i, json["error"])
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
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token.sub(/.\z/) { _1 == "A" ? "E" : "A" })
    assert_response :unauthorized
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token.sub(/.\z/, "B"))
    assert_response :unauthorized, "a secret that is not valid base64"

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
    _, old_token, = key_token([ %w[recipes recipes] ]).tap { |s, *| s.update_columns(token_certificate: nil, token_signer_id: nil) }

    move_to_new_key("recipes", revoke: [ leaked.id ])
    assert_response :unprocessable_entity, "a remaining token must get the new key"
    assert_match "Claude", json["error"]

    move_to_new_key("recipes", tokens: { kept.id => kept_holder }, revoke: [ leaked.id ])
    assert_response :success, "a token from before certificates may be left out: #{response.body}"
    [ leaked_token, old_token ].each do |token|
      get "/api/v1/extensions/recipes/records/recipes", headers: bearer(token)
      assert_includes [ 401, 403 ], response.status
    end
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(kept_token)
    assert_equal [ "Banana nut bread" ], json.map { _1.dig("data", "name") }
    assert_equal [ 2 ], CollectionKey.where(account: @account).distinct.pluck(:key_version)
  end

  test "a re-key in a shared workspace keeps another member's token working" do
    other_identity, other, = create_workspace("other@example.com")
    @account.add_member(other, role: :member)
    session, headers, holder = device_for(other_identity, "Their desktop")
    them = set_up_key(other_identity, session, holder, headers)
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    move_to_new_key("recipes", people: { them.id => them.enc })
    key_token([ %w[recipes recipes] ], headers: headers, expect: :unprocessable_entity)
    theirs, their_token, their_holder = key_token([ %w[recipes recipes] ], headers: headers, signer: them)

    get "/api/v1/collection_keys", headers: @desktop
    assert_equal [ { "public_key" => their_holder.public_key, "certificate" => theirs.token_certificate, "signer_id" => them.id, "collection_keys" => [ { "extension_id" => "recipes", "collection" => "recipes", "key_version" => 1 } ] } ], json["member_tokens"]
    refute_includes response.body, theirs.id
    _, unapproved, = device_for(@identity, "New laptop")
    get "/api/v1/collection_keys", headers: unapproved
    assert_equal [], json["member_tokens"], "only a device that can re-key sees other members' tokens"
    move_to_new_key("recipes", people: { them.id => them.enc })
    assert_response :unprocessable_entity, "leaving their token out is refused"
    move_to_new_key("recipes", people: { them.id => them.enc }, tokens: { theirs.id => their_holder })
    assert_response :unprocessable_entity, "another member's token is named by its public key, not its id"
    move_to_new_key("recipes", people: { them.id => them.enc }, member_tokens: [ their_holder ])
    assert_response :success, response.body
    get "/api/v1/extensions/recipes/records/recipes", headers: bearer(their_token)
    assert_equal [ "Banana nut bread" ], json.map { _1.dig("data", "name") }
  end

  test "re-encrypting refuses records that changed since the device read them" do
    post "/api/v1/extensions/recipes/records/recipes", params: { data: BREAD }.to_json, headers: @desktop
    record = @account.extension_records.sole
    get "/api/v1/extensions/recipes/records/recipes", headers: @desktop
    stale = json
    record.update!(payload: BREAD.merge("name" => "Edited elsewhere"))
    key = SecureRandom.random_bytes(32)
    put "/api/v1/extensions/recipes/encryption/recipes", headers: @desktop, params: {
      key_version: 1, grants: [ @me.signed(@me.enc.wrap(key, "recipes", "recipes", 1), @me.enc.public_key, @account.id).merge("identity_key_id" => @me.id) ],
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
