require "test_helper"

class SignInFlowTest < ActionDispatch::IntegrationTest
  test "a new address gets a magic link, names itself and lands in the web app" do
    assert_enqueued_emails 1 do
      post session_path, params: { email_address: "new@aquamarine.test" }
    end
    assert_redirected_to new_session_magic_link_path(email: "new@aquamarine.test")
    identity = Identity.find_by!(email_address: "new@aquamarine.test")

    post session_magic_link_path, params: { code: identity.magic_links.last.code, email: identity.email_address }
    assert_redirected_to accounts_path
    follow_redirect!
    assert_redirected_to new_profile_path
    follow_redirect!
    assert_select "select[data-timezone]"
    assert_select "script[src*=public]"

    post profile_path, params: { user: { name: "New Person", timezone: "Europe/London" } }
    account = identity.reload.user.accounts.first
    assert_redirected_to account_app_path(account)
    assert_equal "owner", account.memberships.first.role
    assert_equal "Europe/London", account.timezone

    get account_start_path(account)
    assert_redirected_to account_app_path(account)
  end

  test "a second workspace is created in the browser and opens in the web app" do
    identity, user, = create_workspace("more@aquamarine.test")
    sign_in_as(identity)
    post accounts_path, params: { account: { name: "Side project" } }
    account = user.accounts.find_by!(name: "Side project")
    assert_redirected_to account_app_path(account)
    assert_equal user, account.owner

    get accounts_path
    assert_response :success
    assert_select "a", text: "Side project"
  end

  test "the emailed link signs in too" do
    identity, = create_workspace("link@aquamarine.test")
    link = identity.magic_links.create!
    get magic_link_code_session_path(link.code)
    assert_redirected_to accounts_path
    assert link.reload.used_at
  end

  test "a bad or reused code is rejected" do
    identity, = create_workspace("bad@aquamarine.test")
    link = identity.magic_links.create!
    post session_magic_link_path, params: { code: "WRONG000" }
    assert_redirected_to new_session_magic_link_path
    assert_not_nil flash[:alert]
    post session_magic_link_path, params: { code: link.code }
    post session_magic_link_path, params: { code: link.code }
    assert_not_nil flash[:alert]
  end

  test "a malformed address is refused" do
    post session_path, params: { email_address: "not an address" }
    assert_redirected_to new_session_path
    assert_equal 0, Identity.where("email_address LIKE 'not%'").count
  end

  test "sign out ends the browser session" do
    identity, _, account = create_workspace("out@aquamarine.test")
    session_record = sign_in_as(identity)
    get account_start_path(account)
    assert_redirected_to account_app_path(account)
    delete session_path
    assert_redirected_to new_session_path
    assert_not Session.exists?(session_record.id)
    get account_start_path(account)
    assert_redirected_to new_session_path
  end

  test "signed out visitors are sent to sign in and back after" do
    _, _, account = create_workspace("back@aquamarine.test")
    get account_app_path(account)
    assert_redirected_to new_session_path
    assert_equal account_app_path(account), session[:return_to]
  end

  test "the web app's address passed to the sign-in page is where sign-in returns" do
    identity, _, account = create_workspace("deep@aquamarine.test")
    deep_link = "/#{account.id}/app/page/ab%20c"
    get new_session_path(return_to: deep_link)
    link = identity.magic_links.create!
    post session_magic_link_path, params: { code: link.code }
    assert_redirected_to deep_link

    get new_session_path(return_to: "/#{account.id}/app/today")
    assert_redirected_to "/#{account.id}/app/today", "a signed-in browser goes straight back"
  end

  test "a return address outside the web app is ignored" do
    [ "https://evil.example/#{SecureRandom.uuid}/app", "//evil.example/x/app", "/\\evil.example/x/app",
      "/x/app/../../accounts", "/x/app/%2e%2e/%2E./accounts", "/x/apps", "/accounts", "/x/app?next=//evil.example" ].each do |target|
      get new_session_path(return_to: target)
      assert_nil session[:return_to], target
    end
  end

  test "passkey sign in" do
    identity, _, account = create_workspace("key@aquamarine.test")
    client = WebAuthn::FakeClient.new(Aquamarine.origin)
    options = Passkey.registration_options(identity)
    Passkey.register(identity, client.create(challenge: options.challenge), challenge: options.challenge)

    post passkey_options_session_path, as: :json
    challenge = json["challenge"]
    post session_passkey_path, params: { credential: client.get(challenge: challenge) }, as: :json
    assert_response :success
    assert_equal accounts_path, json["redirect"]
    get account_start_path(account)
    assert_redirected_to account_app_path(account)
  end

  test "a passkey signed against a stale challenge is refused" do
    identity, _, _ = create_workspace("nokey@aquamarine.test")
    client = WebAuthn::FakeClient.new(Aquamarine.origin)
    options = Passkey.registration_options(identity)
    Passkey.register(identity, client.create(challenge: options.challenge), challenge: options.challenge)

    post passkey_options_session_path, as: :json
    stale = json["challenge"]
    post passkey_options_session_path, as: :json
    post session_passkey_path, params: { credential: client.get(challenge: stale) }, as: :json
    assert_response :unprocessable_entity
    assert_nil cookies[:session_token].presence
  end

  test "public screens respond" do
    get new_session_path
    assert_response :success
    get new_session_magic_link_path(email: "x@aquamarine.test")
    assert_response :success
    get root_path
    assert_response :success
  end

  test "an invitation is accepted on first sign in" do
    _, _, account = create_workspace("host@aquamarine.test")
    invitation = as_account(account) { account.invitations.create!(email_address: "friend@aquamarine.test") }
    friend = Identity.create!(email_address: "friend@aquamarine.test")
    sign_in_as(friend)
    post profile_path, params: { user: { name: "Friend", timezone: "UTC" } }
    assert invitation.reload.accepted_at
    assert account.reload.member?(friend.user)
  end
end
