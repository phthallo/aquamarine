require "test_helper"

class ApiExtensionRecordsTest < ActionDispatch::IntegrationTest
  MANIFESTS = %w[recipes people].index_with { |id| JSON.parse(Rails.root.join("community/#{id}/manifest.json").read) }.freeze

  BANANA_BREAD = {
    "name" => "Banana nut bread", "servings" => 10,
    "steps" => [
      { "instruction" => "mash", "ingredients" => [ { "amount" => 250, "unit" => "g", "food" => "bananas", "note" => "ripe" } ] },
      { "instruction" => "whisk", "uses" => [], "ingredients" => [ { "amount" => 167, "unit" => "g", "food" => "flour" } ] },
      { "instruction" => "fold", "uses" => [ 0, 1 ] }
    ]
  }.freeze

  setup do
    @identity, @user, @account = create_workspace("ext@example.com")
    @full = device_headers(@identity, @account).merge("Content-Type" => "application/json")
    MANIFESTS.each_value { |m| register(m) }
    assert_response :success
  end

  def register(manifest, headers = @full)
    put "/api/v1/extensions/#{manifest['id']}", params: manifest.slice("name", "version", "collections", "tools").to_json,
      headers: headers.merge("Content-Type" => "application/json")
  end

  def token(scopes, kind: "device", extension_id: nil)
    session = @identity.sessions.create!(kind: kind, name: "Token", scopes: scopes, extension_id: extension_id, account: @account)
    { "Authorization" => "Bearer #{session.token}", "Content-Type" => "application/json", "Accept" => "application/json" }
  end

  def create_recipe(headers, data = BANANA_BREAD)
    post "/api/v1/extensions/recipes/records/recipes", params: { data: data }.to_json, headers: headers
  end

  test "a declaration cannot reach outside its own schema or take another tool's name" do
    recipes = MANIFESTS["recipes"]
    bad = {
      "references another document" => recipes.deep_merge("collections" => { "recipes" => { "schema" => { "properties" => { "x" => { "$ref" => "https://example.com/s.json" } } } } }),
      "is not an object schema" => recipes.deep_merge("collections" => { "recipes" => { "schema" => { "type" => "array" } } }),
      "names an undeclared collection" => recipes.merge("tools" => [ { "name" => "list", "collection" => "nope", "action" => "list", "description" => "x" } ]),
      "takes a built-in tool name" => recipes.merge("id" => "notes", "tools" => [ { "name" => "list", "collection" => "recipes", "action" => "list", "description" => "x" } ])
    }
    bad.each do |what, manifest|
      register(manifest)
      assert_response :unprocessable_entity, what
    end
  end

  test "an extension's token reaches its own records and no other extension's" do
    own = token([], kind: "extension", extension_id: "recipes")
    create_recipe(own)
    assert_response :created
    assert_equal "Banana nut bread", json.dig("data", "name")

    get "/api/v1/extensions/people/records/people", headers: own
    assert_response :forbidden
  end

  test "a token that reads encrypted notes cannot write a plain collection" do
    reader = token(%w[read:notes], kind: "extension", extension_id: "recipes")
    create_recipe(reader)
    assert_response :created

    ExtensionInstall.core_for(@account).update_columns(encrypted_collections: { "pages" => 1 })
    create_recipe(reader)
    assert_response :forbidden
    create_recipe(token([], kind: "extension", extension_id: "recipes"))
    assert_response :created
  end

  test "an extension's files are ciphertext its own token reaches and no other extension's does" do
    own = token([], kind: "extension", extension_id: "people")
    id = SecureRandom.uuid
    ciphertext = CollectionCrypto.encrypt(SecureRandom.bytes(32), "image/png\nbytes", "file|people|#{id}")
    post "/api/v1/extensions/people/files", params: { id: id, ciphertext: ciphertext }.to_json, headers: own
    assert_response :created
    post "/api/v1/extensions/people/files", params: { id: SecureRandom.uuid, ciphertext: "a plain photo" }.to_json, headers: own
    assert_response :unprocessable_entity

    get "/api/v1/extensions/people/files/#{id}", headers: token([], kind: "extension", extension_id: "recipes")
    assert_response :forbidden
    get "/api/v1/extensions/recipes/files/#{id}", headers: token([], kind: "extension", extension_id: "recipes")
    assert_response :not_found
    get "/api/v1/extensions/people/files/#{id}", headers: own
    assert_equal ciphertext, json["ciphertext"]
    delete "/api/v1/extensions/people/files/#{id}", headers: own
    assert_response :no_content
  end

  test "other scoped tokens need the extensions scopes, and cannot mint an extension token to skip them" do
    create_recipe(token(%w[read:extensions]))
    assert_response :forbidden
    create_recipe(token(%w[write:extensions]))
    assert_response :created
    get "/api/v1/extensions/recipes/records/recipes", headers: token(%w[read:notes])
    assert_response :forbidden
    get "/api/v1/extensions/recipes/records/recipes", headers: token(%w[read:extensions])
    assert_equal [ "Banana nut bread" ], json.map { _1.dig("data", "name") }

    post "/api/v1/settings/devices", params: { name: "x", kind: "extension", extension_id: "recipes", scopes: [] }.to_json, headers: token(%w[write:settings])
    assert_response :forbidden
  end

  test "records are checked against the declared schema and encrypted at rest" do
    create_recipe(@full, BANANA_BREAD.merge("servings" => "ten"))
    assert_response :unprocessable_entity
    create_recipe(@full, BANANA_BREAD.merge("calories" => 300))
    assert_response :unprocessable_entity

    create_recipe(@full)
    id = json["id"]
    raw = ExtensionRecord.connection.select_value(ExtensionRecord.sanitize_sql([ "SELECT data FROM extension_records WHERE id = ?", id ]))
    assert_not_includes raw, "Banana"

    patch "/api/v1/extensions/recipes/records/recipes/#{id}", params: { data: { servings: 20, description: nil } }.to_json, headers: @full
    assert_equal 20, json.dig("data", "servings")
    assert_equal "Banana nut bread", json.dig("data", "name")
  end

  test "listing pages through matches with limit and offset" do
    %w[Ada Grace Hedy].each { post "/api/v1/extensions/people/records/people", params: { data: { name: _1 } }.to_json, headers: @full }
    pages = [ 0, 2, 3 ].map do |offset|
      get "/api/v1/extensions/people/records/people", params: { limit: 2, offset: offset }, headers: @full
      json.map { _1.dig("data", "name") }
    end
    assert_equal [ 2, 1, 0 ], pages.map(&:size)
    assert_equal %w[Ada Grace Hedy], pages.flatten.sort
  end

  test "listing filters by contained values and searches text" do
    post "/api/v1/extensions/people/records/people", params: { data: { name: "Ada", company: "Analytical" } }.to_json, headers: @full
    ada = json["id"]
    post "/api/v1/extensions/people/records/people", params: { data: { name: "Grace" } }.to_json, headers: @full
    post "/api/v1/extensions/people/records/interactions", params: { data: { person_ids: [ ada ], date: "2026-11-01", kind: "call" } }.to_json, headers: @full

    get "/api/v1/extensions/people/records/people", params: { query: "analyt" }, headers: @full
    assert_equal [ "Ada" ], json.map { _1.dig("data", "name") }
    get "/api/v1/extensions/people/records/interactions", params: { filter: { person_ids: [ ada ] }.to_json }, headers: @full
    assert_equal 1, json.size
    get "/api/v1/extensions/people/records/interactions", params: { filter: { person_ids: [ "someone-else" ] }.to_json }, headers: @full
    assert_empty json
  end

  test "another workspace's records and registrations stay out of reach" do
    create_recipe(@full)
    id = json["id"]
    other_identity, _, other = create_workspace("other@example.com")
    other_headers = device_headers(other_identity, other).merge("Content-Type" => "application/json")

    get "/api/v1/extensions/recipes/records/recipes/#{id}", headers: other_headers
    assert_response :not_found
    register(MANIFESTS["recipes"], other_headers)
    get "/api/v1/extensions/recipes/records/recipes/#{id}", headers: other_headers
    assert_response :not_found
  end
end
