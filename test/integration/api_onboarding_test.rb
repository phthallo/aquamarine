require "test_helper"

class ApiOnboardingTest < ActionDispatch::IntegrationTest
  GITHUB_USER = { "id" => 4242, "login" => "sam", "email" => "public@aquamarine.test" }.freeze
  GITHUB_EMAILS = [ { "email" => "sam@aquamarine.test", "primary" => true, "verified" => true } ].freeze

  setup do
    @identity, @user, @account = create_workspace("new@aquamarine.test")
    @account.update!(onboarded_at: nil)
    @headers = device_headers(@identity, @account)
  end

  test "onboarding walks through workday, look and first projects" do
    get api_v1_me_path, headers: @headers
    assert_equal false, json.dig("account", "onboarded")

    get api_v1_onboarding_path, headers: @headers
    assert_response :success
    assert_equal false, json["done"]
    assert_equal "09:00", json.dig("preferences", "work_start")
    assert_equal [], json["projects"]

    patch api_v1_onboarding_path, headers: @headers, as: :json,
      params: { step: "workday", preferences: { work_start: "08:00", work_end: "16:00", work_days: %w[monday wednesday], time_format: "12h", week_start: "sunday", timezone: "Europe/Paris" } }
    assert_response :success
    assert_equal false, json["done"]
    @account.reload
    assert_equal "08:00", @account.work_start
    assert_equal %w[monday wednesday], @account.work_days
    assert_equal "Europe/Paris", @account.timezone

    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { step: "look", preferences: { theme: "neon" } }
    assert_response :unprocessable_entity
    assert_match(/Theme/, json["error"])

    tokens = { "dark" => { "bg" => "#0f1420", "radius" => "8px" } }
    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { step: "look", preferences: { theme: "dark", theme_tokens: tokens, theme_style: "discord", accent: "teal", font: "mono" } }
    assert_response :success
    assert_equal "dark", json.dig("preferences", "theme")
    assert_equal "discord", json.dig("preferences", "theme_style")
    assert_equal tokens, json.dig("preferences", "theme_tokens")
    @account.reload
    assert_equal tokens, @account.theme_tokens
    assert_equal "blue", @account.accent, "the accent is set in settings, not onboarding"

    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { step: "first", projects: [ "Work", " ", "Home" ], starter: true }
    assert_response :success
    assert_equal true, json["done"]
    assert_equal %w[Work Home], json["projects"]
    @account.reload
    assert @account.onboarded?
    assert_equal "Start here", @account.pages.find_by(title: "Start here")&.title
    assert_equal 1, @account.routines.count

    # Finishing again neither duplicates the starter content nor adds projects.
    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { step: "first", projects: [ "Again" ], starter: true }
    assert_response :success
    assert_equal %w[Work Home], json["projects"]
    assert_equal 1, @account.routines.count

    get api_v1_me_path, headers: @headers
    assert_equal true, json.dig("account", "onboarded")
  end

  test "the step reached is kept so another device resumes there" do
    get api_v1_onboarding_path, headers: @headers
    assert_equal "workday", json["step"]

    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { step: "workday", preferences: { time_format: "12h" }, at: "look" }
    assert_equal "look", json["step"]
    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { at: "first" }
    assert_equal false, json["done"], "moving to the last step does not finish onboarding"

    get api_v1_onboarding_path, headers: @headers
    assert_equal "first", json["step"]

    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { at: "elsewhere" }
    assert_response :unprocessable_entity
  end

  test "skipping onboarding marks the workspace onboarded with nothing added" do
    patch api_v1_onboarding_path, headers: @headers, as: :json, params: { step: "first", projects: [], starter: false }
    assert_response :success
    assert_equal true, json["done"]
    assert @account.reload.onboarded?
    assert_equal 0, @account.projects.count
    assert_equal 0, @account.pages.count
  end

  test "a native client signs in with GitHub in the browser and polls for the device token" do
    with_provider("github") do
      post github_web_api_v1_session_path, params: { device_name: "Laptop" }, as: :json
      assert_response :created
      code = json["code"]
      assert code.present?
      assert_equal start_session_github_url(code: code), json["url"]

      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :accepted
      assert_equal "pending", json["status"]

      get start_session_github_path(code: code)
      assert_response :redirect
      location = URI(response.location)
      assert_equal "github.com", location.host
      state = Rack::Utils.parse_query(location.query)["state"]
      assert state.present?

      stub_request(:post, "https://github.com/login/oauth/access_token")
        .with(body: hash_including("code" => "abc"))
        .to_return(json_response({ "access_token" => "gh-token" }))
      stub_request(:get, "https://api.github.com/user").with(headers: { "Authorization" => "Bearer gh-token" }).to_return(json_response(GITHUB_USER))
      stub_request(:get, "https://api.github.com/user/emails").to_return(json_response(GITHUB_EMAILS))

      get session_github_path, params: { code: "abc", state: state }
      assert_response :success
      post confirm_session_github_path, params: { approve: "1" }
      assert_select "h1", "You're signed in"
      assert_nil cookies[:session_token].presence, "the browser gets no session of its own"

      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :created
      identity = Identity.find_by!(github_id: "4242")
      device = identity.sessions.devices.sole
      assert_equal device.token, json["token"]
      assert_equal "Laptop", device.name
      assert_nil json["user"]
      assert_equal [], json["accounts"]

      # The token is handed over once.
      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :unauthorized
      assert_match(/expired/, json["error"])
    end
  end

  test "a failed browser sign-in reaches the polling client as an error" do
    with_provider("github") do
      post github_web_api_v1_session_path, as: :json
      code = json["code"]
      get start_session_github_path(code: code)
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]

      stub_request(:post, "https://github.com/login/oauth/access_token")
        .to_return(json_response({ "error" => "bad_verification_code", "error_description" => "The code is wrong" }))
      get session_github_path, params: { code: "abc", state: state }
      assert_response :unprocessable_entity
      assert_select "h1", "Sign-in failed"

      post github_web_token_api_v1_session_path, params: { code: code }, as: :json
      assert_response :unauthorized
      assert_match(/The code is wrong/, json["error"])
      assert_nil Identity.find_by(github_id: "4242")
    end
  end

  test "an unknown or expired code cannot start a browser sign-in" do
    with_provider("github") do
      get start_session_github_path(code: "nope")
      assert_redirected_to new_session_path
      assert_match(/expired/, flash[:alert])

      pending = PendingSignIn.create!
      pending.update!(expires_at: 1.minute.ago)
      post github_web_token_api_v1_session_path, params: { code: pending.code }, as: :json
      assert_response :unauthorized
    end

    post github_web_api_v1_session_path, as: :json
    assert_response :unprocessable_entity
    assert_match(/not set up/, json["error"])
  end
end
