require "test_helper"

class ApiSettingsDataTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("data@aquamarine.test")
    @headers = device_headers(@identity, @account)
  end

  test "export downloads the workspace as json or the pages as a vault zip" do
    as_account(@account) { @account.pages.create!(title: "Plans", body: "# Plans") }
    get api_v1_settings_export_path, headers: @headers
    assert_response :success
    assert_match(/attachment/, response.headers["Content-Disposition"])
    assert_equal "Plans", json["pages"].first["title"]
    assert_equal @account.name, json.dig("workspace", "name")

    get api_v1_settings_export_path(format: :zip), headers: @headers
    assert_response :success
    assert_equal "application/zip", response.media_type
    names = Zip::File.open_buffer(response.body).map(&:name)
    assert_equal [ "Plans.md" ], names
  end

  test "import takes markdown files or a vault zip and answers the counts" do
    note = Rack::Test::UploadedFile.new(StringIO.new("# Hello"), "text/markdown", original_filename: "Hello.md")
    post api_v1_settings_import_path, headers: @headers.except("Accept"), params: { notes: [ note ] }
    assert_response :success
    assert_equal({ "created" => 1, "updated" => 0, "skipped" => 0 }, json)
    assert @account.pages.exists?(title: "Hello")

    zip = Zip::OutputStream.write_buffer { |z| z.put_next_entry("Folder/Hello.md"); z.write("# Again") }.string
    vault = Rack::Test::UploadedFile.new(StringIO.new(zip), "application/zip", original_filename: "vault.zip")
    post api_v1_settings_import_path, headers: @headers.except("Accept"), params: { vault: vault }
    assert_response :success
    assert_equal 1, json["created"]

    post api_v1_settings_import_path, headers: @headers
    assert_response :unprocessable_entity
    bad = Rack::Test::UploadedFile.new(StringIO.new("nope"), "application/zip", original_filename: "bad.zip")
    post api_v1_settings_import_path, headers: @headers.except("Accept"), params: { vault: bad }
    assert_response :unprocessable_entity
    assert_match(/not a zip/, json["error"])
  end

  test "ask settings save the key without ever returning it" do
    get api_v1_settings_ask_path, headers: @headers
    assert_response :success
    assert_equal false, json["key_set"]

    patch api_v1_settings_ask_path, headers: @headers, params: { ai_enabled: true, ai_model: "claude-opus-5-5", ai_api_key: "sk-ant-secret-1234" }
    assert_response :success
    assert_equal true, json["key_set"]
    assert_equal "…1234", json["key_hint"]
    assert_no_match(/secret/, response.body)
    assert @account.reload.ai_ready?

    patch api_v1_settings_ask_path, headers: @headers, params: { ai_api_key: "" }
    assert_equal "sk-ant-secret-1234", @account.reload.ai_api_key

    patch api_v1_settings_ask_path, headers: @headers, params: { clear_key: true }
    assert_equal false, json["key_set"]
    assert_nil @account.reload.ai_api_key

    patch api_v1_settings_ask_path, headers: @headers, params: { ai_model: "bad model!" }
    assert_response :unprocessable_entity
  end

  test "tags list with use counts, rename and delete" do
    tag = as_account(@account) do
      page = @account.pages.create!(title: "Tagged")
      tag = @account.tags.create!(name: "wrk", color: "gray")
      page.taggings.create!(tag: tag)
      tag
    end
    get api_v1_settings_tags_path, headers: @headers
    assert_response :success
    assert_equal [ { "id" => tag.id, "name" => "wrk", "color" => "gray", "uses" => 1 } ], json

    patch api_v1_settings_tag_path(tag), headers: @headers, params: { name: "work", color: "teal" }
    assert_response :success
    assert_equal "work", json["name"]
    assert_equal "teal", tag.reload.color

    patch api_v1_settings_tag_path(tag), headers: @headers, params: { color: "neon" }
    assert_response :unprocessable_entity

    delete api_v1_settings_tag_path(tag), headers: @headers
    assert_response :no_content
    assert_not Tag.exists?(tag.id)
  end

  test "connections list every provider and connect answers a browser url that starts oauth" do
    get api_v1_settings_connections_path, headers: @headers
    assert_response :success
    assert_equal Integrations::PROVIDERS, json.map { _1["provider"] }
    assert_equal false, json.first["configured"]
    assert_nil json.first["connection"]

    post api_v1_settings_connections_path, headers: @headers, params: { provider: "slack" }
    assert_response :unprocessable_entity

    with_provider(:todoist) do
      post api_v1_settings_connections_path, headers: @headers, params: { provider: "todoist" }
      assert_response :success
      url = json["url"]
      assert_match %r{/integrations/todoist/start\?token=}, url

      sign_in_as(@identity)
      get url
      assert_response :redirect
      assert_match %r{\Ahttps://app\.todoist\.com/oauth/authorize\?}, response.location
      assert_match "code_challenge_method=S256", response.location
      assert_equal @account.id, session[:oauth]["account_id"]
    end
  end

  test "a connection the web app started returns to its Integrations settings, one from another device to the app" do
    web_app = @identity.sessions.devices.create!(name: Session::WEB_APP_NAME).token
    with_provider(:todoist) do
      sign_in_as(@identity)
      [ [ { "Authorization" => "Bearer #{web_app}", "Accept" => "application/json" }, "/#{@account.id}/app/settings/integrations" ],
        [ @headers, account_app_path(@account) ] ].each do |headers, back|
        post api_v1_settings_connections_path, headers: headers.merge("X-Aquamarine-Account" => @account.id), params: { provider: "todoist" }
        get json["url"]
        state = Rack::Utils.parse_query(URI(response.location).query)["state"]
        get integrations_callback_path(provider: "todoist", error: "access_denied", state: state)
        assert_redirected_to back
      end
    end
  end

  test "a start link for another user or a stale token is refused" do
    other_identity, = create_workspace("other@aquamarine.test")
    token = OauthStart.token_for("todoist", @account, @user)
    sign_in_as(other_identity)
    get integrations_start_path(provider: "todoist", token: token)
    assert_redirected_to accounts_path
    assert_nil session[:oauth]

    sign_out
    sign_in_as(@identity)
    get integrations_start_path(provider: "todoist", token: "garbage")
    assert_redirected_to accounts_path
  end

  test "connection settings save, sync enqueues and disconnect removes" do
    connection = as_account(@account) { @account.connections.create!(provider: "todoist", access_token: "t", external_account_name: "Me") }
    patch api_v1_settings_connection_path("todoist"), headers: @headers, params: { settings: { push_tasks: false } }
    assert_response :success
    assert_equal false, json.dig("connection", "settings", "push_tasks")
    assert_equal false, Integrations.setting(connection.reload, "push_tasks")

    post sync_api_v1_settings_connection_path("todoist"), headers: @headers
    assert_response :accepted
    assert_enqueued_with job: Integrations::SyncJob

    delete api_v1_settings_connection_path("todoist"), headers: @headers
    assert_response :no_content
    assert_not Connection.exists?(connection.id)
    delete api_v1_settings_connection_path("todoist"), headers: @headers
    assert_response :not_found
  end
end
