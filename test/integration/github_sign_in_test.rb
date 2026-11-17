require "test_helper"

class GithubSignInTest < ActionDispatch::IntegrationTest
  GITHUB_USER = { "id" => 4242, "login" => "sam", "email" => "public@aquamarine.test" }.freeze
  GITHUB_EMAILS = [
    { "email" => "old@aquamarine.test", "primary" => false, "verified" => true },
    { "email" => "sam@aquamarine.test", "primary" => true, "verified" => true }
  ].freeze

  def stub_github_user
    stub_request(:get, "https://api.github.com/user").with(headers: { "Authorization" => "Bearer gh-token" }).to_return(json_response(GITHUB_USER))
    stub_request(:get, "https://api.github.com/user/emails").to_return(json_response(GITHUB_EMAILS))
  end

  test "the sign-in page offers GitHub only when the app is configured" do
    get new_session_path
    assert_select "form[action=?]", session_github_path, count: 0
    assert_select "input[name=email_address]"

    with_provider("github") do
      get new_session_path
      assert_select "form[action=?] button", session_github_path, text: "Sign in with GitHub"
      assert_select "input[name=email_address]", count: 0
    end
  end

  test "web sign-in goes to GitHub and back, linking the identity with the primary email" do
    with_provider("github") do
      post session_github_path
      assert_response :redirect
      location = URI(response.location)
      assert_equal "github.com", location.host
      query = Rack::Utils.parse_query(location.query)
      assert_equal "http://www.example.com/session/github", query["redirect_uri"]
      assert query["state"].present?

      exchange = stub_request(:post, "https://github.com/login/oauth/access_token")
        .with(body: hash_including("code" => "abc", "client_secret" => "test-aquamarine_github_client_secret"))
        .to_return(json_response({ "access_token" => "gh-token" }))
      stub_github_user

      get session_github_path, params: { code: "abc", state: "wrong" }
      assert_redirected_to new_session_path
      assert_not_requested exchange

      post session_github_path
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get session_github_path, params: { code: "abc", state: state }
      assert_redirected_to accounts_path

      identity = Identity.find_by!(github_id: "4242")
      assert_equal "sam@aquamarine.test", identity.email_address
      assert_equal "sam", identity.github_login
      assert_equal 1, identity.sessions.where(kind: "browser").count
    end
  end

  test "a GitHub account with a known email attaches to that identity" do
    identity, = create_workspace("sam@aquamarine.test")
    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "access_token" => "gh-token" }))
      stub_github_user
      post session_github_path
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get session_github_path, params: { code: "abc", state: state }
      assert_redirected_to accounts_path
      assert_equal "4242", identity.reload.github_id
    end
  end

  test "GitHub connects to and disconnects from the signed-in identity" do
    identity, _, account = create_workspace("sam@aquamarine.test")
    sign_in_as(identity)
    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "access_token" => "gh-token" }))
      stub_github_user
      post session_github_path, params: { return_to: account_app_path(account) }
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get session_github_path, params: { code: "abc", state: state }
      assert_redirected_to account_app_path(account)
      assert_equal "4242", identity.reload.github_id
      assert_equal 1, identity.sessions.where(kind: "browser").count, "linking does not start a new session"

      delete session_github_path, params: { return_to: account_app_path(account) }
      assert_redirected_to account_app_path(account)
      assert_nil identity.reload.github_id
    end
  end

  test "a GitHub account cannot take over an identity linked to another GitHub account" do
    identity, = create_workspace("sam@aquamarine.test")
    identity.update!(github_id: "1", github_login: "someone-else")
    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "access_token" => "gh-token" }))
      stub_github_user
      post session_github_path
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get session_github_path, params: { code: "abc", state: state }
      assert_redirected_to new_session_path
      assert_match(/already linked/, flash[:alert])
      assert_equal "1", identity.reload.github_id
      assert_nil cookies[:session_token].presence
    end
  end

  test "native clients use the device flow and poll for the token" do
    with_provider("github") do
      stub_request(:post, "https://github.com/login/device/code")
        .to_return(json_response({ "device_code" => "dev", "user_code" => "ABCD-1234", "verification_uri" => "https://github.com/login/device", "expires_in" => 900, "interval" => 5 }))
      post github_device_api_v1_session_path, as: :json
      assert_response :success
      assert_equal "ABCD-1234", json["user_code"]
      assert_equal "dev", json["device_code"]

      poll = stub_request(:post, "https://github.com/login/oauth/access_token")
        .with(body: hash_including("device_code" => "dev", "grant_type" => GithubSignIn::DEVICE_GRANT))
        .to_return(json_response({ "error" => "authorization_pending" }), json_response({ "error" => "slow_down" }), json_response({ "access_token" => "gh-token" }))
      stub_github_user

      post github_token_api_v1_session_path, params: { device_code: "dev", device_name: "Laptop" }, as: :json
      assert_response :accepted
      assert_equal "pending", json["status"]

      post github_token_api_v1_session_path, params: { device_code: "dev", device_name: "Laptop" }, as: :json
      assert_response :accepted
      assert_equal "slow_down", json["status"], "the client must learn to back off"

      post github_token_api_v1_session_path, params: { device_code: "dev", device_name: "Laptop" }, as: :json
      assert_response :created
      assert json["token"].present?
      assert_equal [], json["accounts"]
      assert_requested poll, times: 3
      assert_equal "Laptop", Identity.find_by!(github_id: "4242").sessions.devices.sole.name
    end
  end

  test "polling for the token does not use up the sign-in rate limit" do
    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "error" => "authorization_pending" }))
      stub_request(:post, "https://github.com/login/device/code")
        .to_return(json_response({ "device_code" => "dev", "user_code" => "ABCD-1234", "verification_uri" => "https://github.com/login/device", "expires_in" => 900, "interval" => 5 }))
      12.times do
        post github_token_api_v1_session_path, params: { device_code: "dev" }, as: :json
        assert_response :accepted
      end
      post github_device_api_v1_session_path, as: :json
      assert_response :success
    end
  end

  test "a browser handoff gives the device a token only after the person approves it" do
    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "access_token" => "gh-token" }))
      stub_github_user
      post github_web_api_v1_session_path, params: { device_name: "Laptop" }, as: :json
      code = json["code"]

      get start_session_github_path(code: code)
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get session_github_path, params: { code: "abc", state: state }
      assert_select "h1", text: "Sign in Laptop?"

      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :accepted, "visiting the link alone must not hand over a token"

      post confirm_session_github_path, params: { approve: "1" }
      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :created
      assert_equal "Laptop", Identity.find_by!(github_id: "4242").sessions.devices.sole.name
    end
  end

  test "cancelling a browser handoff fails the device's sign-in" do
    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "access_token" => "gh-token" }))
      stub_github_user
      post github_web_api_v1_session_path, as: :json
      code = json["code"]
      get start_session_github_path(code: code)
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get session_github_path, params: { code: "abc", state: state }

      post confirm_session_github_path
      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :unauthorized
      assert_empty Identity.find_by!(github_id: "4242").sessions.devices
    end
  end

  test "device flow errors are reported" do
    post github_device_api_v1_session_path, as: :json
    assert_response :unprocessable_entity
    assert_match(/not set up/, json["error"])

    with_provider("github") do
      stub_request(:post, "https://github.com/login/oauth/access_token").to_return(json_response({ "error" => "expired_token", "error_description" => "The code has expired" }))
      post github_token_api_v1_session_path, params: { device_code: "dev" }, as: :json
      assert_response :unauthorized
      assert_match(/expired/, json["error"])
    end
  end
end
