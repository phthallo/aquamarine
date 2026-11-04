require "test_helper"

class NotesTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("notes@aquamarine.test")
    sign_in_as(@identity)
  end

  test "page shows frontmatter properties, tags and a callout" do
    page = as_account(@account) { @account.pages.create!(title: "Trip", body: "---\nstatus: planned\ntags: [travel]\n---\n> [!tip] Pack light\n> one bag") }
    get account_page_path(@account, page)
    assert_select ".properties dt", text: "status"
    assert_select ".properties dd", text: "planned"
    assert_select ".properties dt", text: "tags", count: 0
    assert_select ".chip.tag", text: "travel"
    assert_select ".callout[data-callout=tip] .callout-title", text: "Pack light"
  end

  test "import page accepts markdown files" do
    file = Rack::Test::UploadedFile.new(StringIO.new("---\ntags: [x]\n---\nhello"), "text/markdown", original_filename: "Note.md")
    post account_settings_import_path(@account), params: { notes: [ file ] }
    assert_redirected_to account_pages_path(@account)
    assert_equal [ "x" ], @account.pages.find_by!(title: "Note").tags.map(&:name)
    get account_pages_path(@account)
    assert_select ".flash", text: "1 page added."
  end

  test "import without a file explains what to choose" do
    post account_settings_import_path(@account)
    assert_redirected_to account_settings_import_path(@account)
    follow_redirect!
    assert_select ".flash", text: "Choose a vault zip or some .md files."
  end

  test "vault export downloads a zip" do
    as_account(@account) { @account.pages.create!(title: "One", body: "x") }
    get account_settings_export_path(@account, format: :zip)
    assert_response :success
    assert_equal "application/zip", response.media_type
    assert_equal [ "One.md" ], Zip::File.open_buffer(StringIO.new(response.body)).map(&:name)
  end

  test "ask is hidden until a key is saved and the page explains it" do
    get account_today_path(@account)
    assert_select ".sidebar a", text: "Ask", count: 0
    get account_ask_path(@account)
    assert_redirected_to account_settings_ask_path(@account)

    patch account_settings_ask_path(@account), params: { account: { ai_enabled: "1", ai_api_key: "sk-ant-abc", ai_model: "claude-opus-5-5" } }
    assert_redirected_to account_settings_ask_path(@account)
    assert_equal "sk-ant-abc", @account.reload.ai_api_key
    get account_today_path(@account)
    assert_select ".sidebar a", text: "Ask"

    patch account_settings_ask_path(@account), params: { account: { ai_enabled: "1", ai_api_key: "" } }
    assert_equal "sk-ant-abc", @account.reload.ai_api_key
    get account_settings_ask_path(@account)
    assert_select "input[name='account[ai_api_key]'][value='']"
    assert_select "input[name='account[ai_api_key]'][placeholder=Saved]"

    patch account_settings_ask_path(@account), params: { clear_key: "1", account: { ai_enabled: "1" } }
    assert_nil @account.reload.ai_api_key
  end

  test "ask page answers from notes" do
    @account.update!(ai_enabled: true, ai_api_key: "sk-ant-abc")
    as_account(@account) { @account.pages.create!(title: "Plans", body: "Ship in May") }
    stub_request(:post, "https://api.anthropic.com/v1/messages").to_return(json_response({ id: "m", type: "message", role: "assistant",
      model: "claude-opus-5-5", stop_reason: "end_turn", content: [ { type: "text", text: "May. [Plans]" } ], usage: { input_tokens: 1, output_tokens: 1 } }))
    get account_ask_path(@account, q: "when do we ship")
    assert_response :success
    assert_select ".prose", text: /May/
    assert_select ".section a", text: "Plans"
  end

  test "daily note is created once from the template and kept under Daily notes" do
    as_account(@account) { @account.pages.create!(title: "Daily note", template: true, body: "# {{title}}\n\n- [ ] plan") }
    get account_daily_page_path(@account)
    note = @account.pages.find_by!(title: Time.zone.today.iso8601)
    assert_redirected_to edit_account_page_path(@account, note)
    assert_equal "Daily notes", note.parent.title
    assert_equal "# #{Time.zone.today.iso8601}\n\n- [ ] plan", note.body

    get account_daily_page_path(@account)
    assert_redirected_to account_page_path(@account, note)
    assert_equal 1, @account.pages.where(title: note.title).count
  end

  test "tag chips lead to the pages with that tag" do
    page = as_account(@account) { @account.pages.create!(title: "Deep", body: "work on #focus things") }
    as_account(@account) { @account.pages.create!(title: "Other", body: "no tags") }
    get account_page_path(@account, page)
    assert_select "a.chip.tag[href=?]", account_pages_path(@account, tag: "focus"), text: "focus"
    get account_pages_path(@account, tag: "focus")
    assert_select "#tagged h2", text: /#focus/
    assert_select "#tagged a", text: "Deep"
    assert_select "#tagged a", text: "Other", count: 0
  end

  test "a page downloads as markdown and shows an outline" do
    page = as_account(@account) { @account.pages.create!(title: "Guide", body: "# One\n\n## Two\n\n## Three\n\ntext") }
    get account_page_path(@account, page)
    assert_select ".outline a[href='#two']", text: "Two"
    get account_page_path(@account, page, format: :md)
    assert_equal "text/markdown", response.media_type
    assert_equal page.body, response.body
    assert_match(/filename="Guide.md"/, response.headers["Content-Disposition"])
  end

  test "another account cannot read a page through the api of this one" do
    _, _, other = create_workspace("stranger@aquamarine.test")
    page = as_account(other) { other.pages.create!(title: "Private", body: "x") }
    get account_page_path(@account, page)
    assert_response :not_found
  end
end
