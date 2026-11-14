require "test_helper"

class AppControllerTest < ActionDispatch::IntegrationTest
  setup do
    @identity, _user, @account = create_workspace("sam@example.com")
    sign_in_as @identity
  end

  test "serves the client build signed in with a device token for the workspace" do
    with_client_build do
      get account_app_path(@account)
      assert_response :success
      assert_includes response.body, %(<base href="/client/">)
      device = @identity.sessions.devices.find_by!(name: "Web app")
      assert_includes response.body, device.token
      assert_includes response.body, @account.id
      assert_includes response.body, "./assets/index.js"
    end
  end

  test "sends a content security policy that allows only its own scripts and the extension frame" do
    with_client_build do
      get account_app_path(@account)
      policy = response.headers["Content-Security-Policy"]
      script_src = policy[/script-src ([^;]+)/, 1].split
      nonce = script_src.find { _1.start_with?("'nonce-") }.delete_prefix("'nonce-").delete_suffix("'")
      assert_includes response.body, %(nonce="#{nonce}"), "the bootstrap script carries the nonce"
      relay = Rails.root.join("clients/app/src/extensions/relay.js").read.strip
      assert_includes script_src, "'sha256-#{Digest::SHA256.base64digest(relay)}'"
      assert_not_includes script_src, "'unsafe-inline'"
      assert_not_includes script_src, "'unsafe-eval'"
      assert_match "frame-ancestors 'none'", policy
    end
  end

  test "reuses the browser's device token" do
    with_client_build do
      get account_app_path(@account)
      get account_app_path(@account)
      assert_response :success
      assert_equal 1, @identity.sessions.devices.where(name: "Web app").count
    end
  end

  test "another person's workspace redirects to the workspace list" do
    _, _, other = create_workspace("other@example.com")
    get account_app_path(other)
    assert_redirected_to accounts_path
  end

  test "says when the client is not built" do
    stub_const(AppController, :INDEX, Pathname.new("/nonexistent/index.html")) do
      get account_app_path(@account)
      assert_response :service_unavailable
    end
  end

  test "with the Slint client chosen, serves its build signed in through the boot JSON, at any app address" do
    # The page's CSRF token is what the web app's sign-out form sends.
    ActionController::Base.allow_forgery_protection = true
    with_slint_build do
      [ account_app_path(@account), "/#{@account.id}/app/page/123", "/#{@account.id}/app/settings/integrations" ].each do |path|
        get path
        assert_response :success
        boot = JSON.parse(Nokogiri::HTML(response.body).at_css("script#boot[type='application/json']").text)
        device = @identity.sessions.devices.find_by!(name: Session::WEB_APP_NAME)
        assert_equal({ "server" => "http://www.example.com", "token" => device.token, "account" => @account.id }, boot)
        assert_equal "no-store", response.headers["Cache-Control"]
        assert_select "canvas#canvas"
        assert_select "script[type=module][src]", 0
      end
      assert_equal 1, @identity.sessions.devices.where(name: Session::WEB_APP_NAME).count

      csrf = Nokogiri::HTML(response.body).at_css("meta[name=csrf-token]")["content"]
      post session_path, params: { _method: "delete", authenticity_token: csrf }
      assert_redirected_to new_session_path
      get account_app_path(@account)
      assert_redirected_to new_session_path
    end
  ensure
    ActionController::Base.allow_forgery_protection = false
  end

  test "the Slint page lets its wasm and its nonced module script run and nothing inline besides" do
    with_slint_build do
      get account_app_path(@account)
      policy = response.headers["Content-Security-Policy"]
      script_src = policy[/script-src ([^;]+)/, 1].split
      nonce = script_src.find { _1.start_with?("'nonce-") }.delete_prefix("'nonce-").delete_suffix("'")
      assert_select "script[type=module][nonce=?]", nonce
      assert_includes script_src, "'wasm-unsafe-eval'"
      assert_not_includes script_src, "'unsafe-inline'"
      assert_not_includes script_src, "'unsafe-eval'"
      style = Nokogiri::HTML(response.body).at_css("style").text
      assert_equal [ "'self'", "'sha256-#{Digest::SHA256.base64digest(style)}'" ], policy[/style-src ([^;]+)/, 1].split
      assert_equal "'self'", policy[/connect-src ([^;]+)/, 1]
      assert_match "frame-ancestors 'none'", policy
    end
  end

  test "the Slint build's wasm and fonts are served compressed, with their types, cached for good" do
    dir = Rails.root.join("clients/web/dist/app-assets/test-#{SecureRandom.hex(4)}")
    dir.mkpath
    { "aquamarine_web_bg.wasm" => "application/wasm", "inter-italic-latin.ttf" => "font/ttf" }.each do |name, type|
      dir.join(name).binwrite("raw")
      dir.join("#{name}.br").binwrite("brotli")
      get "/app-assets/#{dir.basename}/#{name}", headers: { "Accept-Encoding" => "gzip, br" }
      assert_response :success
      assert_equal type, response.media_type
      assert_equal "br", response.headers["Content-Encoding"]
      assert_equal "brotli", response.body
      assert_match "immutable", response.headers["Cache-Control"]
    end
  ensure
    FileUtils.rm_rf(dir)
  end

  test "says when the Slint client is chosen but not built" do
    with_web_client("slint") do
      stub_const(AppController, :SLINT_INDEX, Pathname.new("/nonexistent/index.html")) do
        get account_app_path(@account)
        assert_response :service_unavailable
      end
    end
  end

  private

  def with_web_client(value)
    saved = ENV["AQUAMARINE_WEB_CLIENT"]
    ENV["AQUAMARINE_WEB_CLIENT"] = value
    yield
  ensure
    saved.nil? ? ENV.delete("AQUAMARINE_WEB_CLIENT") : ENV["AQUAMARINE_WEB_CLIENT"] = saved
  end

  def with_slint_build
    Dir.mktmpdir do |dir|
      index = Pathname.new(dir).join("index.html")
      index.write(Rails.root.join("clients/web/index.html").read.gsub("@ASSETS@", "/app-assets/0123456789abcdef").sub("@EMOJI_FONT@", ""))
      with_web_client("slint") { stub_const(AppController, :SLINT_INDEX, index) { yield } }
    end
  end

  def with_client_build
    Dir.mktmpdir do |dir|
      index = Pathname.new(dir).join("index.html")
      index.write(%(<!doctype html><html><head><title>Aquamarine</title><script type="module" src="./assets/index.js"></script></head><body><div id="app"></div></body></html>))
      stub_const(AppController, :INDEX, index) { yield }
    end
  end

  def stub_const(mod, name, value)
    old = mod.const_get(name)
    mod.send(:remove_const, name)
    mod.const_set(name, value)
    yield
  ensure
    mod.send(:remove_const, name)
    mod.const_set(name, old)
  end
end
