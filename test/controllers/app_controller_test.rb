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

  test "the web app's token is reused by its browser and signing out with it ends the browser session" do
    with_client_build do
      get account_app_path(@account)
      get account_app_path(@account)
      device = @identity.sessions.devices.sole
      assert_equal "Web app", device.name
      assert device.expires_at.present?

      delete api_v1_session_path, headers: { "Authorization" => "Bearer #{device.token}" }
      assert_response :no_content
      assert_empty @identity.sessions.reload
      get account_app_path(@account)
      assert_redirected_to new_session_path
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

  private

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
