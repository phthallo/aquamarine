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
