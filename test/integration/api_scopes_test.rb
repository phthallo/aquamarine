require "test_helper"

# Scoped tokens: what a token with a scope list can and cannot reach. Full
# tokens (no list) are what the rest of the suite uses, so their access is
# covered there.
class ApiScopesTest < ActionDispatch::IntegrationTest
  # Sign-in and server description need no scope.
  UNSCOPED = %w[api/v1/servers api/v1/sessions api/v1/profiles].freeze

  setup do
    @identity, @user, @account = create_workspace("scopes@aquamarine.test")
    @full = device_headers(@identity, @account)
  end

  test "a token without scopes is refused on every API route" do
    headers = scoped_headers
    api_routes.each do |verb, path, controller|
      process(verb, path, headers: headers)
      assert_response :forbidden, "#{verb.upcase} #{path} (#{controller})"
      assert_match(/scope|token/, json["error"], "#{verb.upcase} #{path}")
    end
  end

  # A user's own AI providers, keys and MCP servers are reachable only with a
  # full token, whatever scopes a token holds.
  # Collection keys stay with the app's own sessions: a scoped token that
  # could re-key a collection could replace its records with ciphertext no
  # one can open.
  FULL_ONLY = %w[api/v1/ai/ api/v1/collection_keys api/v1/extension_encryptions api/v1/identity_keys api/v1/invitations api/v1/settings/passkeys].freeze

  test "a token with every scope is refused on the AI and collection key routes" do
    headers = scoped_headers(*ApiScope::ALL)
    routes = api_routes.select { |_, _, controller| controller.start_with?(*FULL_ONLY) }
    assert_equal FULL_ONLY.size, FULL_ONLY.count { |prefix| routes.any? { _3.start_with?(prefix) } }
    routes.each do |verb, path, controller|
      process(verb, path, headers: headers)
      assert_response :forbidden, "#{verb.upcase} #{path} (#{controller})"
    end
  end

  test "a token with every scope is refused on no API route" do
    headers = scoped_headers(*ApiScope::ALL)
    api_routes.each do |verb, path, controller|
      next if controller.start_with?(*FULL_ONLY) || (controller == "api/v1/settings/devices" && verb != :post)
      process(verb, path, headers: headers)
      refused = response.status == 401 || (response.status == 403 && json["error"].match?(/scope|token/))
      assert_not refused, "#{verb.upcase} #{path} (#{controller}): #{response.body}"
    end
  end

  test "a read scope opens its family's reads and nothing else" do
    headers = scoped_headers("read:tasks")
    get api_v1_tasks_path, headers: headers
    assert_response :success
    post api_v1_tasks_path, headers: headers, params: { title: "No" }
    assert_response :forbidden
    assert_equal [ "write:tasks" ], json["scopes"]
    get api_v1_pages_path, headers: headers
    assert_response :forbidden
    assert_equal [ "read:notes" ], json["scopes"]

    headers = scoped_headers("write:tasks")
    post api_v1_tasks_path, headers: headers, params: { title: "Yes" }
    assert_response :created
    get api_v1_tasks_path, headers: headers
    assert_response :forbidden
  end

  test "a scoped token cannot hand out a scope it lacks" do
    headers = scoped_headers("write:settings", "read:tasks")
    post api_v1_settings_devices_path, headers: headers, params: { name: "Wider", scopes: %w[read:tasks write:tasks] }
    assert_response :forbidden
    assert_match "write:tasks", json["error"]

    post api_v1_settings_devices_path, headers: headers, params: { name: "Narrower", scopes: %w[read:tasks] }
    assert_response :created
    assert_equal %w[read:tasks], json["scopes"]
    narrower = { "Authorization" => "Bearer #{json['token']}", "X-Aquamarine-Account" => @account.id }
    get api_v1_tasks_path, headers: narrower
    assert_response :success
    get api_v1_settings_devices_path, headers: narrower
    assert_response :forbidden

    post api_v1_settings_devices_path, headers: headers, params: { name: "Same" }
    assert_response :created
    assert_equal %w[write:settings read:tasks], json["scopes"]
  end

  test "a scoped token works only in the workspace it was made in" do
    other = Account.create!(name: "Second", timezone: "UTC", onboarded_at: Time.current)
    other.add_member(@user, role: :owner)

    post api_v1_settings_devices_path, headers: @full, params: { name: "Word count", kind: "extension", scopes: %w[read:tasks] }
    scoped = { "Authorization" => "Bearer #{json['token']}", "Accept" => "application/json" }
    get api_v1_tasks_path, headers: scoped
    assert_response :success, "no header means the bound workspace"
    get api_v1_tasks_path, headers: scoped.merge("X-Aquamarine-Account" => other.id)
    assert_response :not_found

    get api_v1_tasks_path, headers: @full.merge("X-Aquamarine-Account" => other.id)
    assert_response :success, "a full token still reaches every workspace"
  end

  test "a full token hands out full tokens, scoped ones and extension tokens" do
    post api_v1_settings_devices_path, headers: @full, params: { name: "Phone" }
    assert_response :created
    assert_nil json["scopes"]

    post api_v1_settings_devices_path, headers: @full, params: { name: "Word count", kind: "extension", extension_id: "word-count", scopes: %w[read:notes] }
    assert_response :created
    assert_equal "extension", json["kind"]
    assert_equal "word-count", json["extension_id"]
    get api_v1_settings_devices_path, headers: @full
    assert_equal %w[read:notes], json.find { _1["extension_id"] == "word-count" }["scopes"]

    post api_v1_settings_devices_path, headers: @full, params: { name: "Bad", scopes: %w[read:everything] }
    assert_response :unprocessable_entity
  end

  test "search and the change feed answer only the families the token reads" do
    @account.pages.create!(title: "Milk notes", body: "about milk")
    @account.tasks.create!(title: "Buy milk")

    get api_v1_search_path, headers: scoped_headers("read:notes"), params: { q: "milk" }
    assert_response :success
    assert_equal [ "Milk notes" ], json["pages"].map { _1["title"] }
    assert_empty json["tasks"]

    get api_v1_changes_path, headers: @full, params: { since: 0 }
    cursor = json["cursor"]
    assert_equal %w[Page Task], json["changes"].map { _1["type"] }.uniq.sort

    get api_v1_changes_path, headers: scoped_headers("read:tasks"), params: { since: 0 }
    assert_response :success
    assert_equal [ "Task" ], json["changes"].map { _1["type"] }.uniq
    assert_equal cursor, json["cursor"]
  end

  test "me lists tag colours only to a token that reads tags" do
    @account.tags.create!(name: "home", color: "blue")
    @account.tags.create!(name: "misc", color: "gray")
    get api_v1_me_path, headers: scoped_headers("read:workspace", "read:tags")
    assert_equal({ "home" => "blue" }, json["tag_colors"])
    get api_v1_me_path, headers: scoped_headers("read:workspace")
    assert_equal({}, json["tag_colors"])
  end

  test "a browser's session cookie does not widen a scoped token sent with it" do
    sign_in_as(@identity)
    get api_v1_tasks_path, headers: scoped_headers("read:notes")
    assert_response :forbidden
  end

  test "an extension that reads encrypted notes writes nothing the server keeps as plain text" do
    starts = 1.day.from_now.change(hour: 9)
    writes = {
      api_v1_tasks_path => { title: "Copied" },
      api_v1_projects_path => { name: "Copied" },
      api_v1_calendar_events_path => { title: "Copied", starts_at: starts.iso8601, ends_at: (starts + 1.hour).iso8601 }
    }
    writers = %w[write:tasks write:projects write:calendar]
    ExtensionInstall.core_for(@account).update_columns(encrypted_collections: { "pages" => 1 })
    reader = scoped_headers("read:notes", *writers, kind: "extension")
    writes.each do |path, params|
      post path, params: params, headers: reader
      assert_response :forbidden, path
    end
    [ scoped_headers(*writers, kind: "extension"), scoped_headers("read:notes", *writers) ].each do |headers|
      writes.each do |path, params|
        post path, params: params, headers: headers
        assert_response :created, path
      end
    end
  end

  private

  def scoped_headers(*scopes, kind: "device")
    token = @identity.sessions.create!(kind: kind, name: "Scoped", scopes: scopes, extension_id: kind == "extension" ? "word-count" : nil).token
    { "Authorization" => "Bearer #{token}", "X-Aquamarine-Account" => @account.id, "Accept" => "application/json" }
  end

  # Every /api/v1 route as [verb, path with ids filled in, controller].
  def api_routes
    Rails.application.routes.routes.filter_map do |route|
      path = route.path.spec.to_s.sub("(.:format)", "")
      next unless path.start_with?("/api/v1/")
      controller = route.defaults[:controller]
      next if UNSCOPED.include?(controller)
      [ route.verb.downcase.to_sym, path.gsub(/:\w+/) { SecureRandom.uuid }, controller ]
    end
  end
end
