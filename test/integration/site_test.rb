require "test_helper"

class SiteTest < ActionDispatch::IntegrationTest
  test "the home page offers sign-in to visitors and the app to people signed in" do
    get root_path
    assert_response :success
    assert_select "header a[href=?]", new_session_path, text: "Sign in"

    identity, = create_workspace("home@aquamarine.test")
    sign_in_as(identity)
    get root_path
    assert_response :success
    assert_select "header a[href=?]", accounts_path, text: "Open app"
    assert_select "header a", text: "Sign in", count: 0
  end
end
