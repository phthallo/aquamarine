require "test_helper"

class SiteTest < ActionDispatch::IntegrationTest
  test "the home page offers sign-in to visitors and the app to people signed in" do
    get root_path
    assert_response :success
    assert_select "header a[href=?]", new_session_path, text: "Sign in"
    assert_select "footer a[href=?]", doc_path("self-hosting")

    identity, = create_workspace("home@aquamarine.test")
    sign_in_as(identity)
    get root_path
    assert_response :success
    assert_select "header a[href=?]", accounts_path, text: "Open app"
    assert_select "header a", text: "Sign in", count: 0
  end

  test "the docs pages render for visitors" do
    get docs_path
    assert_response :success

    get doc_path("api")
    assert_response :success
    assert_select ".endpoint-head code", text: "GET /tasks"

    get doc_path("mcp")
    assert_response :success
    assert_select ".endpoint-head code", text: "notes_list"

    get doc_path("publishing")
    assert_response :success
    assert_select "td code", text: "_aquamarine.notes.example.com"

    get doc_path("self-hosting")
    assert_response :success
    assert_select "code", text: /AQUAMARINE_ENCRYPTION_PRIMARY_KEY/

    get doc_path("extensions")
    assert_response :success
    assert_select "a[href=?]", doc_path("extension-api")
    assert_select "a[href=?]", "/extensions/word-count/main.js"

    get doc_path("extension-components")
    assert_response :success
    assert_select "h2#uicrud"
    assert_select "a[href=?]", "#uiform"

    get doc_path("extension-api")
    assert_response :success
    assert_select "h2#scopes"
    assert_select "a[href=?]", "#{doc_path("extension-components")}#uicrud"
    assert_select ".docs-table td code", text: "read:notes"

    get doc_path("sharing-extensions")
    assert_response :success
    assert_select "a[href=?]", doc_path("extensions")

    get "/docs/nope"
    assert_response :not_found
  end
end
