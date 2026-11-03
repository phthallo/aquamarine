require "test_helper"

# Two people sign up on one deployment. Neither can see or touch the other's
# workspace by URL, by API or by search.
class TwoAccountsTest < ActionDispatch::IntegrationTest
  setup do
    @ana_identity, @ana, @ana_account = create_workspace("ana@aquamarine.test")
    @ben_identity, @ben, @ben_account = create_workspace("ben@aquamarine.test")
    @ana_task = as_account(@ana_account) { @ana_account.tasks.create!(title: "Ana secret task") }
    @ben_task = as_account(@ben_account) { @ben_account.tasks.create!(title: "Ben secret task") }
    @ben_page = as_account(@ben_account) { @ben_account.pages.create!(title: "Ben's page") }
  end

  test "each person sees only their own workspace" do
    sign_in_as(@ana_identity)
    get account_inbox_path(@ana_account)
    assert_response :success
    assert_match "Ana secret task", response.body
    assert_no_match "Ben secret task", response.body
  end

  test "another workspace's screens redirect away" do
    sign_in_as(@ana_identity)
    [ account_today_path(@ben_account), account_inbox_path(@ben_account), account_settings_profile_path(@ben_account),
      account_task_path(@ben_account, @ben_task), account_page_path(@ben_account, @ben_page) ].each do |path|
      get path
      assert_redirected_to accounts_path, "#{path} should not be reachable"
    end
  end

  test "records from another workspace are not found through your own" do
    sign_in_as(@ana_identity)
    get account_task_path(@ana_account, @ben_task)
    assert_response :not_found
    patch account_task_path(@ana_account, @ben_task), params: { task: { title: "Hijacked" } }
    assert_response :not_found
    assert_equal "Ben secret task", @ben_task.reload.title
  end

  test "search stays inside the workspace" do
    sign_in_as(@ana_identity)
    get account_search_path(@ana_account, q: "secret")
    assert_match "Ana secret task", response.body
    assert_no_match "Ben secret task", response.body
  end

  test "the api scopes by the chosen workspace and refuses others" do
    headers = device_headers(@ana_identity, @ana_account)
    get api_v1_tasks_path, headers: headers
    assert_equal [ "Ana secret task" ], json.map { _1["title"] }

    get api_v1_task_path(@ben_task), headers: headers
    assert_response :not_found

    get api_v1_tasks_path, headers: device_headers(@ana_identity, @ben_account)
    assert_response :not_found

    get api_v1_changes_path, headers: headers, params: { since: 0 }
    assert_equal [ @ana_task.id ], json["changes"].map { _1["record_id"] }.uniq
  end

  test "a task cannot be moved into another workspace's project through the api" do
    project = as_account(@ben_account) { @ben_account.projects.create!(name: "Ben's project") }
    post api_v1_tasks_path, headers: device_headers(@ana_identity, @ana_account), params: { title: "Sneaky", project_id: project.id }
    assert_response :not_found
  end

  test "an invited member joins without gaining the inviter's other workspaces" do
    sign_in_as(@ana_identity)
    post account_settings_members_path(@ana_account), params: { email_address: "ben@aquamarine.test" }
    assert_redirected_to account_settings_members_path(@ana_account)
    assert @ana_account.reload.member?(@ben)
    sign_out
    sign_in_as(@ben_identity)
    get account_inbox_path(@ana_account)
    assert_response :success
    assert_match "Ana secret task", response.body
    get account_inbox_path(@ben_account)
    assert_response :success
    sign_out
    sign_in_as(@ana_identity)
    get account_inbox_path(@ben_account)
    assert_redirected_to accounts_path
  end

  test "only the owner can delete a workspace" do
    @ana_account.add_member(@ben)
    sign_in_as(@ben_identity)
    delete account_delete_path(@ana_account)
    assert Account.exists?(@ana_account.id)
    sign_out
    sign_in_as(@ana_identity)
    delete account_delete_path(@ana_account)
    assert_not Account.exists?(@ana_account.id)
    assert Account.exists?(@ben_account.id)
    assert_equal [ "Ben secret task" ], Task.pluck(:title)
  end
end
