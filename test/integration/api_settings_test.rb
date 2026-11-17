require "test_helper"

class ApiSettingsTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("owner@aquamarine.test")
    @headers = device_headers(@identity, @account)
  end

  test "devices list every session, hand out a token once and refuse to drop the current one" do
    get api_v1_settings_devices_path, headers: @headers
    assert_response :success
    assert_equal [ true ], json.map { _1["current"] }
    assert_nil json.first["token"]

    post api_v1_settings_devices_path, headers: @headers, params: { name: "Phone" }
    assert_response :created
    token = json["token"]
    assert_equal "Phone", json["name"]
    assert_equal false, json["current"]
    get api_v1_me_path, headers: @headers.merge("Authorization" => "Bearer #{token}")
    assert_response :success

    get api_v1_settings_devices_path, headers: @headers
    assert_equal 2, json.size
    assert json.none? { _1.key?("token") }
    phone = json.find { _1["name"] == "Phone" }
    current = json.find { _1["current"] }

    delete api_v1_settings_device_path(current["id"]), headers: @headers
    assert_response :unprocessable_entity
    delete api_v1_settings_device_path(phone["id"]), headers: @headers
    assert_response :no_content
    get api_v1_me_path, headers: @headers.merge("Authorization" => "Bearer #{token}")
    assert_response :unauthorized
  end

  test "webhooks show the secret on create only, toggle and delete" do
    post api_v1_settings_webhooks_path, headers: @headers, params: { url: "https://hooks.example.com/a", events: %w[task.completed] }
    assert_response :created
    assert json["secret"].present?
    assert_equal [ "task.completed" ], json["events"]
    id = json["id"]

    get api_v1_settings_webhooks_path, headers: @headers
    assert_equal [ id ], json.map { _1["id"] }
    assert_nil json.first["secret"]

    patch api_v1_settings_webhook_path(id), headers: @headers, params: { enabled: false }
    assert_equal false, json["enabled"]

    post api_v1_settings_webhooks_path, headers: @headers, params: { url: "ftp://nope", events: [] }
    assert_response :unprocessable_entity
    post api_v1_settings_webhooks_path, headers: @headers, params: { url: "https://hooks.example.com/b", events: %w[task.exploded] }
    assert_response :unprocessable_entity

    delete api_v1_settings_webhook_path(id), headers: @headers
    assert_response :no_content
    assert_equal 0, @account.webhooks.count
  end

  test "members are listed, invited by email and removed by managers only" do
    get api_v1_settings_members_path, headers: @headers
    assert_response :success
    assert_equal [ "owner" ], json["members"].map { _1["role"] }
    assert_equal true, json["members"].first["you"]
    assert_equal "owner@aquamarine.test", json["members"].first["email_address"]
    assert_empty json["invitations"]

    assert_enqueued_emails 1 do
      post api_v1_settings_invitations_path, headers: @headers, params: { email_address: "New@Aquamarine.test" }
    end
    assert_response :created
    assert_equal [ "new@aquamarine.test" ], json["invitations"].map { _1["email_address"] }
    invitation_id = json["invitations"].first["id"]

    post api_v1_settings_invitations_path, headers: @headers, params: { email_address: "nope" }
    assert_response :unprocessable_entity

    other_identity, other_user, = create_workspace("other@aquamarine.test")
    post api_v1_settings_invitations_path, headers: @headers, params: { email_address: "other@aquamarine.test" }
    assert_response :created
    post accept_api_v1_invitation_path(json["invitations"].last["id"]), headers: device_headers(other_identity)
    get api_v1_settings_members_path, headers: @headers
    assert_equal %w[owner member], json["members"].map { _1["role"] }
    membership_id = json["members"].last["id"]

    other_headers = device_headers(other_identity, @account)
    get api_v1_settings_members_path, headers: other_headers
    assert_response :success
    assert_equal false, json["members"].first["you"]
    delete api_v1_settings_member_path(membership_id), headers: other_headers
    assert_response :forbidden
    post api_v1_settings_invitations_path, headers: other_headers, params: { email_address: "x@aquamarine.test" }
    assert_response :forbidden

    owner_membership = @account.memberships.owner.first
    delete api_v1_settings_member_path(owner_membership.id), headers: @headers
    assert_response :unprocessable_entity

    delete api_v1_settings_invitation_path(invitation_id), headers: @headers
    assert_response :no_content
    delete api_v1_settings_member_path(membership_id), headers: @headers
    assert_response :no_content
    assert_equal false, @account.member?(other_user)
    assert_empty @account.invitations.pending
  end

  test "passkeys register against a signed challenge, rename and delete" do
    client = WebAuthn::FakeClient.new(Aquamarine.origin)

    post options_api_v1_settings_passkeys_path, headers: @headers
    assert_response :success
    assert_equal @identity.email_address, json.dig("user", "name")
    challenge = json["challenge"]
    token = json["challenge_token"]

    post api_v1_settings_passkeys_path, headers: @headers, params: { name: "Laptop", credential: client.create(challenge: challenge) }, as: :json
    assert_response :unprocessable_entity
    post api_v1_settings_passkeys_path, headers: @headers, params: { name: "Laptop", challenge_token: token, credential: client.create(challenge: challenge) }, as: :json
    assert_response :created
    assert_equal "Laptop", json["name"]
    id = json["id"]
    assert_equal 1, @identity.passkeys.count

    post options_api_v1_settings_passkeys_path, headers: @headers
    stale_token = token
    token = json["challenge_token"]
    post api_v1_settings_passkeys_path, headers: @headers, params: { challenge_token: stale_token, credential: client.create(challenge: json["challenge"]) }, as: :json
    assert_response :unprocessable_entity
    travel 6.minutes do
      post api_v1_settings_passkeys_path, headers: @headers, params: { challenge_token: token, credential: client.create(challenge: challenge) }, as: :json
      assert_response :unprocessable_entity
    end

    get api_v1_settings_passkeys_path, headers: @headers
    assert_equal [ id ], json.map { _1["id"] }
    patch api_v1_settings_passkey_path(id), headers: @headers, params: { name: "Work laptop" }
    assert_equal "Work laptop", json["name"]
    delete api_v1_settings_passkey_path(id), headers: @headers
    assert_response :no_content
    assert_equal 0, @identity.passkeys.count
  end

  test "workspace-wide settings change only for managers" do
    member_identity, member, = create_workspace("member@aquamarine.test")
    @account.add_member(member, role: :member)
    member_headers = device_headers(member_identity, @account)

    post api_v1_settings_webhooks_path, headers: member_headers, params: { url: "https://hooks.example.test/x", events: [ "task.created" ] }
    assert_response :forbidden
    patch api_v1_settings_ask_path, headers: member_headers, params: { ai_api_key: "sk-member" }
    assert_response :forbidden
    put "/api/v1/extensions/recipes", headers: member_headers, params: { name: "Recipes", version: "1", tools: [ { name: "x" } ] }
    assert_response :forbidden
    patch api_v1_me_path, headers: member_headers, params: { preferences: { custom_css: "body{}", theme: "dark" } }
    assert_response :success
    assert_equal [ "", "dark" ], [ @account.reload.preference("custom_css"), @account.preference("theme") ]
    assert_nil @account.ai_api_key
    assert_empty @account.webhooks
  end

  test "a scoped token cannot list or sign out other devices" do
    headers = { "Authorization" => "Bearer #{@identity.sessions.create!(kind: 'device', name: 'MCP', scopes: %w[read:settings write:settings]).token}", "X-Aquamarine-Account" => @account.id }
    phone = @identity.sessions.create!(kind: "device", name: "Phone")

    get api_v1_settings_devices_path, headers: headers
    assert_response :forbidden
    delete api_v1_settings_device_path(phone), headers: headers
    assert_response :forbidden
    assert Session.exists?(phone.id)
  end
end
