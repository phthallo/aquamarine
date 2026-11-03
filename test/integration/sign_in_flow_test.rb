require "test_helper"

class SignInFlowTest < ActionDispatch::IntegrationTest
  test "a new address gets a magic link and lands in onboarding" do
    assert_enqueued_emails 1 do
      post session_path, params: { email_address: "new@aquamarine.test" }
    end
    assert_redirected_to new_session_magic_link_path(email: "new@aquamarine.test")
    identity = Identity.find_by!(email_address: "new@aquamarine.test")

    post session_magic_link_path, params: { code: identity.magic_links.last.code, email: identity.email_address }
    assert_redirected_to accounts_path
    follow_redirect!
    assert_redirected_to new_profile_path

    post profile_path, params: { user: { name: "New Person", timezone: "Europe/London" } }
    account = identity.reload.user.accounts.first
    assert_redirected_to account_onboarding_path(account)
    assert_equal "owner", account.memberships.first.role

    patch account_onboarding_path(account), params: { step: "workday", account: { work_start: "08:00", work_end: "16:00", work_days: %w[monday wednesday] } }
    assert_redirected_to account_onboarding_path(account, step: "look")
    patch account_onboarding_path(account), params: { step: "look", account: { theme: "dark", accent: "teal" } }
    assert_redirected_to account_onboarding_path(account, step: "first")
    patch account_onboarding_path(account), params: { step: "first", projects: [ "Work", "", "Home" ], starter: "1" }
    assert_redirected_to account_start_path(account)

    account.reload
    assert account.onboarded?
    assert_equal "08:00", account.work_start
    assert_equal "dark", account.theme
    assert_equal %w[Work Home], account.projects.ordered.pluck(:name)
    assert account.pages.exists?(title: "Start here")

    get account_start_path(account)
    assert_redirected_to account_today_path(account)
    get account_today_path(account)
    assert_response :success
    assert_select "html[data-theme=dark][data-accent=teal]"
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
    get account_today_path(account)
    assert_response :success
    delete session_path
    assert_redirected_to new_session_path
    assert_not Session.exists?(session_record.id)
    get account_today_path(account)
    assert_redirected_to new_session_path
  end

  test "signed out visitors are sent to sign in and back after" do
    _, _, account = create_workspace("back@aquamarine.test")
    get account_inbox_path(account)
    assert_redirected_to new_session_path
  end

  test "passkey sign in" do
    identity, _, account = create_workspace("key@aquamarine.test")
    client = WebAuthn::FakeClient.new(Aquamarine.origin)
    sign_in_as(identity)

    post options_account_settings_passkeys_path(account), as: :json
    assert_response :success
    challenge = json["challenge"]
    post account_settings_passkeys_path(account), params: { name: "Phone", credential: client.create(challenge: challenge) }, as: :json
    assert_response :success
    assert_equal 1, identity.passkeys.count
    get account_settings_passkeys_path(account)
    assert_select "input[value=Phone]"
    sign_out

    post passkey_options_session_path, as: :json
    challenge = json["challenge"]
    post session_passkey_path, params: { credential: client.get(challenge: challenge) }, as: :json
    assert_response :success
    assert_equal accounts_path, json["redirect"]
    get account_today_path(account)
    assert_response :success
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
end
