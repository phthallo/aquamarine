require "test_helper"

# Every screen renders for a workspace with data in it.
class ScreensTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("walk@aquamarine.test")
    sign_in_as(@identity)
    as_account(@account) do
      @project = @account.projects.create!(name: "Work", keyword: "work")
      @task = @account.tasks.create!(title: "Write the notes", project: @project, scheduled_at: Time.zone.now.change(hour: 10), duration_minutes: 45, tag_names: "writing")
      @account.tasks.create!(title: "Overdue", due_on: Time.zone.today - 1)
      @account.tasks.create!(title: "Done", status: "done", completed_at: Time.current)
      @account.calendar_events.create!(title: "Standup", starts_at: Time.zone.now.change(hour: 11), ends_at: Time.zone.now.change(hour: 11, min: 15))
      @page = @account.pages.create!(title: "Start here", body: "# Hello\n\n[[Other]] and #tag", tag_names: "tag")
      @template = @account.pages.create!(title: "Weekly review", template: true, body: "{{date}}")
      @routine = @account.routines.create!(name: "Morning", days: Routine::DAYS, steps_attributes: [ { name: "Shower", estimated_seconds: 600 } ])
      @run = @routine.start!
      @focus = @account.focus_sessions.create!(task: @task, started_at: 5.minutes.ago, planned_minutes: 25)
      @account.notifications.create!(kind: "routine_due", title: "Morning is due", path: "/")
      @account.webhooks.create!(url: "https://hooks.example.test/x", events: Webhook::EVENTS)
    end
  end

  test "every screen responds" do
    a = @account
    paths = [
      account_today_path(a), account_inbox_path(a), account_tasks_path(a), account_calendar_path(a), account_report_path(a), account_search_path(a, q: "notes"),
      account_task_path(a, @task), edit_account_task_path(a, @task), new_account_capture_path(a),
      account_projects_path(a), account_project_path(a, @project), edit_account_project_path(a, @project), new_account_project_path(a),
      account_pages_path(a), account_page_path(a, @page), edit_account_page_path(a, @page), new_account_page_path(a), account_page_path(a, @template),
      account_routines_path(a), account_routine_path(a, @routine), edit_account_routine_path(a, @routine), new_account_routine_path(a),
      account_routine_run_path(a, @routine, @run),
      account_focus_session_path(a, @focus),
      account_notifications_path(a),
      account_settings_profile_path(a), account_settings_appearance_path(a), account_settings_workday_path(a), account_settings_notifications_path(a),
      account_settings_passkeys_path(a), account_settings_devices_path(a), account_settings_webhooks_path(a), account_settings_members_path(a),
      account_settings_export_path(a), account_settings_tags_path(a), account_settings_connections_path(a),
      new_account_path
    ]
    second = Account.create!(name: "Second", timezone: "UTC", onboarded_at: Time.current)
    second.add_member(@user, role: :owner)
    paths << accounts_path
    paths.each do |path|
      get path
      assert_response :success, "#{path} responded #{response.status}"
      assert_no_match(/translation missing/, response.body, path)
    end
    get account_settings_path(a)
    assert_redirected_to account_settings_profile_path(a)
    get new_account_routine_run_path(a, @routine)
    assert_redirected_to account_routine_run_path(a, @routine, @run), "a routine already running opens that run"
    @run.abandon!
    get new_account_routine_run_path(a, @routine)
    assert_response :success
    get new_account_focus_session_path(a)
    assert_redirected_to account_focus_session_path(a, @focus), "a focus session already running opens that session"
    @focus.finish!("finished")
    get new_account_focus_session_path(a, task_id: @task.id)
    assert_response :success
    get "/capture", params: { text: "Shared from phone" }
    assert_redirected_to new_account_capture_path(a, text: "Shared from phone"), "shared text opens capture in the first workspace"
    follow_redirect!
    assert_match "Shared from phone", response.body
  end

  test "the tasks page remembers the chosen view and carries the tasks as JSON" do
    get account_tasks_path(@account, view: "matrix")
    assert_response :success
    assert_equal "matrix", @account.reload.task_view
    assert_select "[data-controller=views][data-views-view-value=matrix]"
    assert_select ".vswitch a[aria-current=page]", text: "Matrix"
    assert_includes response.body, "Write the notes"

    get account_tasks_path(@account, view: "pie")
    assert_response :success
    assert_select "[data-views-view-value=matrix]", 1, "an unknown view falls back to the saved one"

    get account_tasks_path(@account)
    assert_select "[data-views-view-value=matrix]"
  end

  test "public screens respond" do
    sign_out
    get new_session_path
    assert_response :success
    get new_session_magic_link_path(email: "x@aquamarine.test")
    assert_response :success
    get root_path
    assert_response :success
  end

  test "a finished routine run shows its summary" do
    @run.complete_current!("done")
    get account_routine_run_path(@account, @routine, @run)
    assert_response :success
    assert_match "Shower", response.body
  end

  test "a workspace that has not finished onboarding is sent there" do
    @account.update!(onboarded_at: nil)
    get account_start_path(@account)
    assert_redirected_to account_onboarding_path(@account)
    get account_onboarding_path(@account)
    assert_response :success
    %w[look first].each do |step|
      get account_onboarding_path(@account, step: step)
      assert_response :success
    end
  end
end
