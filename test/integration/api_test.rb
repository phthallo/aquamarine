require "test_helper"

class ApiTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("api@aquamarine.test")
    @headers = device_headers(@identity, @account)
  end

  test "requests without a token are refused" do
    get api_v1_me_path, headers: { "Accept" => "application/json" }
    assert_response :unauthorized
    get api_v1_me_path, headers: { "Authorization" => "Bearer nope" }
    assert_response :unauthorized
  end

  test "me returns the user, the workspace preferences and a cursor" do
    get api_v1_me_path, headers: @headers
    assert_response :success
    assert_equal "api@aquamarine.test", json.dig("user", "email_address")
    assert_equal "system", json.dig("account", "preferences", "theme")
    assert json.key?("cursor")
  end

  test "a native client updates any preference" do
    patch api_v1_me_path, headers: @headers, params: { preferences: {
      theme: "dark", accent: "rose", time_format: "12h", task_view: "kanban", work_start: "08:30",
      work_days: %w[monday tuesday], focus_minutes: 40, routine_reminders: false, custom_css: "body{}",
      task_filter: { status: "all", tag: "work", from: "2026-11-01", other: "dropped" },
      layout: { tabs: [ { route: "today" } ], panes: { left: { widgets: [ { kind: "toc" } ], size: 240 } } },
      today_dashboard: { cards: [ { kind: "summary" }, { kind: "note", page_id: "p1" } ] },
      theme_tokens: { dark: { bg: "#101010", radius: "8px" } },
      themes: { "Night" => { look: { theme: "dark", accent: "rose" }, tokens: { dark: { bg: "#101010" } }, css: "" } }
    } }
    assert_response :success
    assert_equal "dark", json.dig("account", "preferences", "theme")
    assert_equal({ "dark" => { "bg" => "#101010", "radius" => "8px" } }, json.dig("account", "preferences", "theme_tokens"))
    assert_equal "#101010", json.dig("account", "preferences", "themes", "Night", "tokens", "dark", "bg")
    assert_equal "kanban", json.dig("account", "preferences", "task_view")
    assert_equal({ "status" => "all", "tag" => "work", "from" => "2026-11-01" }, json.dig("account", "preferences", "task_filter"))
    assert_equal [ { "kind" => "toc" } ], json.dig("account", "preferences", "layout", "panes", "left", "widgets")
    assert_equal [ { "kind" => "summary" }, { "kind" => "note", "page_id" => "p1" } ], json.dig("account", "preferences", "today_dashboard", "cards")
    @account.reload
    assert_equal "rose", @account.accent
    assert_equal "08:30", @account.work_start
    assert_equal %w[monday tuesday], @account.work_days
    assert_equal 40, @account.focus_minutes
    assert_equal false, @account.routine_reminders
    assert_equal "body{}", @account.custom_css

    patch api_v1_me_path, headers: @headers, params: { preferences: { theme: "neon" } }
    assert_response :unprocessable_entity
    patch api_v1_me_path, headers: @headers, params: { preferences: { task_view: "pie" } }
    assert_response :unprocessable_entity
  end

  test "a user with one workspace needs no account header" do
    get api_v1_me_path, headers: @headers.except("X-Aquamarine-Account")
    assert_equal @account.id, json.dig("account", "id")
  end

  test "tasks round trip and every write shows in the change feed" do
    get api_v1_changes_path, headers: @headers, params: { since: 0 }
    cursor = json["cursor"]

    post api_v1_tasks_path, headers: @headers, params: { title: "From the extension", tags: %w[web], due_on: "2026-11-05", priority: 2 }
    assert_response :created
    id = json["id"]
    assert_equal [ "web" ], json["tags"]

    patch api_v1_task_path(id), headers: @headers, params: { scheduled_at: "2026-11-05T10:00:00Z", duration_minutes: 20 }
    assert_equal "planned", json["status"]
    assert_equal "2026-11-05T10:20:00.000Z", json["scheduled_end"]

    post complete_api_v1_task_path(id), headers: @headers
    assert_equal "done", json["status"]
    post reopen_api_v1_task_path(id), headers: @headers
    assert_equal "planned", json["status"]

    get api_v1_changes_path, headers: @headers, params: { since: cursor }
    actions = json["changes"].select { _1["record_id"] == id }.map { _1["action"] }
    assert_equal [ "created", "updated", "updated", "updated" ], actions
    assert_equal "From the extension", json["changes"].last.dig("record", "title")
    assert_equal false, json["more"]

    delete api_v1_task_path(id), headers: @headers
    assert_response :no_content
    get api_v1_changes_path, headers: @headers, params: { since: cursor }
    deleted = json["changes"].find { _1["record_id"] == id && _1["action"] == "deleted" }
    assert_nil deleted["record"]
  end

  test "a preference or onboarding change shows in the change feed without the account's fields" do
    get api_v1_changes_path, headers: @headers, params: { since: 0 }
    cursor = json["cursor"]

    patch api_v1_me_path, headers: @headers, params: { preferences: { theme: "dark" } }, as: :json
    assert_response :success
    patch api_v1_me_path, headers: @headers, params: { preferences: { theme: "dark" } }, as: :json

    get api_v1_changes_path, headers: @headers, params: { since: cursor }
    account_changes = json["changes"].select { _1["type"] == "Account" }
    assert_equal 1, account_changes.size, "an unchanged write adds no entry"
    assert_equal @account.id, account_changes.first["record_id"]
    assert_nil account_changes.first["record"]
  end

  test "invalid writes return the error" do
    post api_v1_tasks_path, headers: @headers, params: { title: "" }
    assert_response :unprocessable_entity
    assert_match(/Title/, json["error"])
  end

  test "captures create tasks" do
    post api_v1_captures_path, headers: @headers, params: { text: "- Milk\n- Eggs 10m", source: "android" }
    assert_response :created
    assert_equal 2, @account.tasks.count
  end

  test "parse fills task fields from one line without creating a task" do
    project = as_account(@account) { @account.projects.create!(name: "Work", keyword: "work") }
    post api_v1_parse_path, headers: @headers, params: { text: "Call mum tomorrow at 5pm 20m !high #work #family @ the office" }
    assert_response :success
    assert_equal "Call mum", json["title"]
    assert_equal 20, json["duration_minutes"]
    assert_equal 3, json["priority"]
    assert_equal [ "family" ], json["tags"]
    assert_equal project.id, json["project_id"]
    assert_equal "the office", json["location"]
    assert_equal Date.tomorrow.iso8601, json["due_on"]
    assert_match(/T17:00:00/, json["scheduled_at"])
    assert_equal 0, @account.tasks.count

    post api_v1_tasks_path, headers: @headers, params: { title: "Here", location: "the office", category: "errand", recurrence: "" }
    assert_response :created
    assert_equal "the office", json["location"]
    assert_equal "errand", json["category"]
    assert_nil json["recurrence"]
    assert_equal [], json["record_refs"]

    patch api_v1_task_path(json["id"]), headers: @headers, params: { record_refs: [ "people/ada-1", "people/ada-1", "recipes/soup" ] }
    assert_equal [ "people/ada-1", "recipes/soup" ], json["record_refs"]
    task_id = json["id"]
    get api_v1_tasks_path, headers: @headers, params: { reference: "recipes/soup" }
    assert_equal [ task_id ], json.map { _1["id"] }
    get api_v1_tasks_path, headers: @headers, params: { reference: "recipes/sou" }
    assert_equal [], json
    patch api_v1_task_path(task_id), headers: @headers, params: { record_refs: [ "../pages/x" ] }
    assert_response :unprocessable_entity
    patch api_v1_task_path(task_id), headers: @headers.merge("Content-Type" => "application/json"), params: { record_refs: [] }.to_json
    assert_equal [], json["record_refs"]
  end

  test "pages list, show and update" do
    page = as_account(@account) { @account.pages.create!(title: "Notes", body: "hello [[Trip#Day 1|the trip]]") }
    get api_v1_pages_path, headers: @headers
    assert_equal [ "Notes" ], json.map { _1["title"] }
    assert_nil json.first["body"]
    assert_equal [ "Trip" ], json.first["links"]
    patch api_v1_page_path(page), headers: @headers, params: { body: "---\ntags: [travel]\ncategory: Planning\ndate: 2026-11-20\n---\nchanged" }
    assert_equal [ "travel" ], json["tags"]
    assert_equal "Planning", json["category"]
    assert_equal "2026-11-20", json["date"]
    get api_v1_pages_path, headers: @headers
    assert_equal "Planning", json.first["category"]
    get api_v1_pages_path, headers: @headers, params: { q: "nothing" }
    assert_empty json
  end

  test "pages list the notes that refer to an extension's record" do
    as_account(@account) do
      @account.pages.create!(title: "Lunch", body: "with [@Anna](aquamarine:people/r1)")
      @account.pages.create!(title: "Other", body: "with [@Anna](aquamarine:crm/r1)")
    end
    get api_v1_pages_path, headers: @headers, params: { reference: "people/r1" }
    assert_equal [ "Lunch" ], json.map { _1["title"] }
  end

  test "projects are created, edited, reordered, archived and deleted" do
    post api_v1_projects_path, headers: @headers, params: { name: "Work", color: "teal", keyword: " Work " }
    assert_response :created
    work = json["id"]
    assert_equal "work", json["keyword"]
    assert_equal 0, json["position"]
    post api_v1_projects_path, headers: @headers, params: { name: "Home", color: "rose" }
    home = json["id"]
    assert_equal 1, json["position"]
    post api_v1_projects_path, headers: @headers, params: { name: "", color: "neon" }
    assert_response :unprocessable_entity
    assert_match(/Name/, json["error"])

    page = as_account(@account) { @account.pages.create!(title: "Office notes") }
    patch api_v1_project_path(work), headers: @headers, params: { name: "Office", color: "blue", page_id: page.id }
    assert_equal [ "Office", "blue", page.id ], json.values_at("name", "color", "page_id")

    post reorder_api_v1_projects_path, headers: @headers, params: { ids: [ home, work ] }
    assert_response :no_content
    get api_v1_projects_path, headers: @headers
    assert_equal [ "Home", "Office" ], json.map { _1["name"] }

    post archive_api_v1_project_path(home), headers: @headers
    assert_not_nil json["archived_at"]
    get api_v1_projects_path, headers: @headers
    assert_equal [ "Office" ], json.map { _1["name"] }
    get api_v1_projects_path, headers: @headers, params: { archived: 1 }
    assert_equal [ "Home", "Office" ], json.map { _1["name"] }
    post restore_api_v1_project_path(home), headers: @headers
    assert_nil json["archived_at"]

    task = as_account(@account) { @account.tasks.create!(title: "Report", project_id: work) }
    delete api_v1_project_path(work), headers: @headers
    assert_response :no_content
    assert_nil task.reload.project_id
    get api_v1_project_path(work), headers: @headers
    assert_response :not_found
  end

  test "routines run from the api with time prediction" do
    routine = as_account(@account) { @account.routines.create!(name: "Evening", steps_attributes: [ { name: "Tidy", estimated_seconds: 300 }, { name: "Read", estimated_seconds: 600 } ]) }
    get api_v1_routines_path, headers: @headers
    assert_equal 900, json.first["predicted_seconds"]

    post api_v1_routine_runs_path(routine), headers: @headers, params: { finish_by: 10.minutes.from_now.iso8601 }
    assert_response :created
    run_id = json["id"]
    predicted = json["steps"].map { _1["predicted_seconds"] }
    assert_in_delta 200, predicted[0], 2
    assert_in_delta 400, predicted[1], 2
    assert json["predicted_finish_at"]

    post advance_api_v1_routine_run_path(routine, run_id), headers: @headers
    assert_equal "done", json["steps"].first["outcome"]
    assert_equal json["steps"].last["id"], json["current_step_run_id"]
    post abandon_api_v1_routine_run_path(routine, run_id), headers: @headers
    assert_equal "abandoned", json["status"]
  end

  test "routines are created with steps, edited, archived, restored and deleted" do
    post api_v1_routines_path, headers: @headers, params: {
      name: "Morning", icon: "☀", color: "amber", finish_by: "08:30", days: %w[monday tuesday],
      steps_attributes: [ { name: "Stretch", estimated_seconds: 120 }, { name: "Coffee", estimated_minutes: 5, optional: true, position: 1 } ]
    }
    assert_response :created
    id = json["id"]
    assert_equal [ "08:30", %w[monday tuesday], 0 ], json.values_at("finish_by", "days", "position")
    assert_equal [ [ "Stretch", 120, false ], [ "Coffee", 300, true ] ], json["steps"].map { _1.values_at("name", "estimated_seconds", "optional") }
    stretch, coffee = json["steps"].map { _1["id"] }

    post api_v1_routines_path, headers: @headers, params: { name: "", color: "amber" }
    assert_response :unprocessable_entity
    assert_match(/Name/, json["error"])

    reading = as_account(@account) { @account.pages.create!(title: "Reading list") }
    patch api_v1_routine_path(id), headers: @headers, as: :json, params: {
      name: "Early morning", finish_by: "", days: [],
      steps_attributes: [ { id: stretch, _destroy: true }, { id: coffee, name: "Tea" }, { name: "Read", estimated_seconds: 600, position: 2, page_id: reading.id } ]
    }
    assert_response :ok
    assert_equal [ "Early morning", nil, [] ], json.values_at("name", "finish_by", "days")
    assert_equal [ [ "Tea", nil ], [ "Read", reading.id ] ], json["steps"].map { _1.values_at("name", "page_id") }

    post archive_api_v1_routine_path(id), headers: @headers
    assert_not_nil json["archived_at"]
    get api_v1_routines_path, headers: @headers
    assert_equal [], json
    get api_v1_routines_path, headers: @headers, params: { archived: 1 }
    assert_equal [ "Early morning" ], json.map { _1["name"] }
    post restore_api_v1_routine_path(id), headers: @headers
    assert_nil json["archived_at"]

    delete api_v1_routine_path(id), headers: @headers
    assert_response :no_content
    get api_v1_routine_path(id), headers: @headers
    assert_response :not_found
  end

  test "pages are archived, restored, favorited and duplicated" do
    page = as_account(@account) { @account.pages.create!(title: "Trip", body: "Packing for {{title}}", template: true) }

    post archive_api_v1_page_path(page), headers: @headers
    assert_not_nil json["archived_at"]
    get api_v1_pages_path, headers: @headers
    assert_equal [], json
    get api_v1_pages_path, headers: @headers, params: { archived: 1 }
    assert_equal [ "Trip" ], json.map { _1["title"] }
    post restore_api_v1_page_path(page), headers: @headers
    assert_nil json["archived_at"]

    post favorite_api_v1_page_path(page), headers: @headers
    assert_equal true, json["favorite"]
    post favorite_api_v1_page_path(page), headers: @headers
    assert_equal false, json["favorite"]

    post duplicate_api_v1_page_path(page), headers: @headers
    assert_response :created
    assert_not_equal page.id, json["id"]
    assert_equal [ "Trip", "Packing for Trip", false ], json.values_at("title", "body", "template")
  end

  test "daily finds or creates today's note" do
    get api_v1_daily_page_path, headers: @headers
    assert_response :created
    assert_equal [ Time.zone.today.iso8601, true ], json.values_at("title", "created")
    id = json["id"]
    assert_equal Page::DAILY_FOLDER, @account.pages.find(json["parent_id"]).title

    get api_v1_daily_page_path, headers: @headers
    assert_response :ok
    assert_equal [ id, false ], json.values_at("id", "created")
  end

  test "tasks pause, resume, unschedule, reorder and autoplan" do
    first, second = as_account(@account) do
      [ @account.tasks.create!(title: "First", position: 0, scheduled_at: Time.zone.now.change(hour: 9)), @account.tasks.create!(title: "Second", position: 1) ]
    end

    post pause_api_v1_task_path(first), headers: @headers
    assert_not_nil json["paused_at"]
    post resume_api_v1_task_path(first), headers: @headers
    assert_nil json["paused_at"]

    post unschedule_api_v1_task_path(first), headers: @headers
    assert_equal [ nil, "inbox" ], json.values_at("scheduled_at", "status")

    post reorder_api_v1_tasks_path, headers: @headers, params: { ids: [ second.id, first.id ] }
    assert_response :no_content
    get api_v1_tasks_path, headers: @headers
    assert_equal [ "Second", "First" ], json.map { _1["title"] }

    post reorder_api_v1_tasks_path, headers: @headers, params: { ids: [ first.id ], board_column: 3 }
    assert_equal "done", first.reload.status

    post autoplan_api_v1_tasks_path, headers: @headers, params: { from: Date.tomorrow.iso8601, to: (Date.tomorrow + 2).iso8601 }
    assert_equal [ Date.tomorrow.iso8601, (Date.tomorrow + 2).iso8601, 1 ], json.values_at("from", "to", "planned")
    assert_equal "planned", second.reload.status
    assert_equal Date.tomorrow, second.scheduled_at.in_time_zone.to_date
  end

  test "today returns the plan for the day" do
    as_account(@account) { @account.tasks.create!(title: "Now", scheduled_at: Time.zone.now.change(hour: 9)) }
    get api_v1_today_path, headers: @headers
    assert_response :success
    assert_includes response.body, "Now"
  end

  test "calendar returns events and tasks per day for a range" do
    as_account(@account) do
      @account.calendar_events.create!(title: "Standup", starts_at: Time.zone.parse("2026-11-03 09:00"), ends_at: Time.zone.parse("2026-11-03 09:15"), source: "aquamarine")
      @account.calendar_events.create!(title: "Next week", starts_at: Time.zone.parse("2026-11-10 09:00"), ends_at: Time.zone.parse("2026-11-10 10:00"), source: "aquamarine")
      @account.tasks.create!(title: "Write report", scheduled_at: Time.zone.parse("2026-11-04 14:00"))
      @account.tasks.create!(title: "Pay rent", due_on: Date.new(2026, 11, 5))
    end
    get api_v1_calendar_path, headers: @headers, params: { from: "2026-11-02", to: "2026-11-08" }
    assert_response :success
    assert_equal "2026-11-02", json["from"]
    assert_equal "2026-11-08", json["to"]
    assert_equal 7, json["days"].size
    assert_equal (8..18).to_a, json["hours"]
    by_date = json["days"].index_by { _1["date"] }
    assert_equal [ "Standup" ], by_date["2026-11-03"]["events"].map { _1["title"] }
    assert_equal [ "Write report" ], by_date["2026-11-04"]["scheduled"].map { _1["title"] }
    assert_equal [ "Pay rent" ], by_date["2026-11-05"]["due"].map { _1["title"] }
    assert_empty by_date["2026-11-02"]["events"]

    get api_v1_calendar_path, headers: @headers, params: { from: "2026-11-10", to: "2026-11-10" }
    assert_equal 1, json["days"].size
    assert_equal [ "Next week" ], json["days"].first["events"].map { _1["title"] }

    get api_v1_calendar_path, headers: @headers
    assert_equal 7, json["days"].size
    assert_equal Time.zone.today.beginning_of_week(:monday).to_s, json["from"]

    get api_v1_calendar_path, headers: @headers, params: { from: "2026-01-01", to: "2026-12-31" }
    assert_equal 31, json["days"].size

    get api_v1_calendar_path, headers: @headers, params: { from: "yesterday" }
    assert_response :bad_request
  end

  test "an extension's yearly event shows every year, and its token changes only its own events" do
    session = @identity.sessions.create!(kind: "extension", name: "People", scopes: %w[read:calendar write:calendar], extension_id: "people", account: @account)
    people = { "Authorization" => "Bearer #{session.token}", "Accept" => "application/json" }
    post api_v1_calendar_events_path, headers: people, params: { title: "Anna's birthday", starts_at: "2000-03-14T00:00:00Z", ends_at: "2000-03-15T00:00:00Z", all_day: true, recurrence: "yearly", record_id: "r1", extension_id: "crm" }
    assert_response :created
    birthday = json["id"]
    assert_equal [ "people", "r1", "yearly" ], json.values_at("extension_id", "record_id", "recurrence")

    get api_v1_calendar_path, headers: @headers, params: { from: "2026-03-14", to: "2026-03-14" }
    event = json["days"].first["events"].sole
    assert_equal [ birthday, "2026-03-14T00:00:00.000Z" ], event.values_at("id", "starts_at")
    get api_v1_calendar_path, headers: @headers, params: { from: "2026-03-15", to: "2026-03-20" }
    assert json["days"].all? { _1["events"].empty? }

    get api_v1_calendar_events_path, headers: people, params: { record_id: "r1" }
    assert_equal [ birthday ], json.map { _1["id"] }
    post api_v1_calendar_events_path, headers: people, params: { title: "Lunch with Anna", starts_at: "2026-03-20T12:00:00Z", ends_at: "2026-03-20T13:00:00Z", record_id: "r1" }
    get api_v1_calendar_events_path, headers: people, params: { id: birthday }
    assert_equal [ birthday ], json.map { _1["id"] }
    mine = as_account(@account) { @account.calendar_events.create!(title: "Dentist", starts_at: Time.current, ends_at: 1.hour.from_now, source: "aquamarine") }
    patch api_v1_calendar_event_path(mine), headers: people, params: { title: "Moved" }
    assert_response :not_found
  end

  test "calendar events round trip" do
    post api_v1_calendar_events_path, headers: @headers, params: { title: "Dentist", starts_at: "2026-11-06T10:00:00Z", ends_at: "2026-11-06T10:30:00Z", location: "High St", meeting_url: "https://meet.example/abc" }
    assert_response :created
    id = json["id"]
    assert_equal "aquamarine", json["source"]
    assert_equal "High St", json["location"]
    assert_equal "2026-11-06T10:30:00.000Z", json["ends_at"]

    assert_equal [], json["record_refs"]

    patch api_v1_calendar_event_path(id), headers: @headers, params: { title: "Dentist (moved)", starts_at: "2026-11-06T11:00:00Z", ends_at: "2026-11-06T11:30:00Z", all_day: true, record_refs: [ "people/ada-1" ] }
    assert_response :success
    assert_equal "Dentist (moved)", json["title"]
    assert_equal [ "people/ada-1" ], json["record_refs"]
    assert_equal true, json["all_day"]
    get api_v1_calendar_events_path, headers: @headers, params: { reference: "people/ada-1" }
    assert_equal [ id ], json.map { _1["id"] }
    get api_v1_calendar_events_path, headers: @headers, params: { reference: "people/ada" }
    assert_equal [], json
    get api_v1_calendar_event_path(id), headers: @headers
    assert_equal "Dentist (moved)", json["title"]

    patch api_v1_calendar_event_path(id), headers: @headers, params: { tags: [ "Health", "errands" ] }
    assert_equal %w[errands health], json["tags"].sort
    @account.calendar_events.create!(title: "Untagged", starts_at: Time.current, ends_at: 1.hour.from_now, source: "aquamarine")
    get api_v1_calendar_events_path, headers: @headers, params: { tag: "health" }
    assert_equal [ id ], json.map { _1["id"] }
    assert_equal %w[errands health], json.first["tags"].sort

    patch api_v1_calendar_event_path(id), headers: @headers, params: { ends_at: "2026-11-06T09:00:00Z" }
    assert_response :unprocessable_entity
    assert_match(/after the start/, json["error"])

    post api_v1_calendar_events_path, headers: @headers, params: { starts_at: "2026-11-06T10:00:00Z", ends_at: "2026-11-06T10:30:00Z" }
    assert_response :unprocessable_entity

    _, _, other = create_workspace("other@aquamarine.test")
    stranger = as_account(other) { other.calendar_events.create!(title: "Private", starts_at: Time.current, ends_at: 1.hour.from_now, source: "aquamarine") }
    patch api_v1_calendar_event_path(stranger), headers: @headers, params: { title: "Mine now" }
    assert_response :not_found
    delete api_v1_calendar_event_path(stranger), headers: @headers
    assert_response :not_found

    delete api_v1_calendar_event_path(id), headers: @headers
    assert_response :no_content
    assert_nil CalendarEvent.find_by(id: id)
  end

  test "focus sessions start from a task, stretch, and finish the task" do
    task = as_account(@account) { @account.tasks.create!(title: "Write", duration_minutes: 30) }
    post api_v1_focus_sessions_path, headers: @headers, params: { task_id: task.id }
    assert_response :created
    id = json["id"]
    assert_equal 30, json["planned_minutes"]
    assert_equal "Write", json["task_title"]
    assert_nil json["ended_at"]

    post api_v1_focus_sessions_path, headers: @headers, params: { planned_minutes: 10 }
    assert_response :success
    assert_equal id, json["id"], "a second start answers the running session"

    patch api_v1_focus_session_path(id), headers: @headers, params: { delta: 5 }
    assert_equal 35, json["planned_minutes"]
    patch api_v1_focus_session_path(id), headers: @headers, params: { delta: -300 }
    assert_equal 1, json["planned_minutes"]

    post finish_api_v1_focus_session_path(id), headers: @headers, params: { outcome: "finished", then: "done" }
    assert_equal "finished", json["outcome"]
    assert json["ended_at"]
    assert_equal "done", task.reload.status

    post api_v1_focus_sessions_path, headers: @headers, params: { planned_minutes: 500 }
    assert_response :created
    assert_equal 240, json["planned_minutes"]
    assert_nil json["task_id"]
    second = json["id"]

    get api_v1_focus_sessions_path, headers: @headers
    assert_equal [ second, id ], json.map { _1["id"] }
  end

  test "focus on a block under way runs to its end, resizes it, and complete now trims it" do
    started = 20.minutes.ago.change(sec: 0)
    task = as_account(@account) { @account.tasks.create!(title: "Draft", scheduled_at: started, duration_minutes: 60) }
    post api_v1_focus_sessions_path, headers: @headers, params: { task_id: task.id }
    id = json["id"]
    assert_in_delta 40, json["planned_minutes"], 1, "the session ends with the block"

    patch api_v1_focus_session_path(id), headers: @headers, params: { delta: 15, auto_extend: true }
    assert json["auto_extend"]
    assert_equal 75, task.reload.duration_minutes, "extending moves the block's end"

    post finish_api_v1_focus_session_path(id), headers: @headers, params: { outcome: "finished", then: "done_now" }
    task.reload
    assert_equal "done", task.status
    assert_in_delta 20, task.duration_minutes, 1, "the block ends when the task was completed"
  end

  test "focus sessions run offline keep the client's times, never in the future" do
    post finish_api_v1_focus_session_path(@account.focus_sessions.running.first || @account.focus_sessions.create!(started_at: Time.current, planned_minutes: 1)), headers: @headers, params: { outcome: "stopped" }
    started = 2.hours.ago.change(usec: 0)
    post api_v1_focus_sessions_path, headers: @headers, params: { planned_minutes: 25, started_at: started.iso8601 }
    assert_response :created
    assert_equal started, Time.zone.parse(json["started_at"])
    id = json["id"]

    post finish_api_v1_focus_session_path(id), headers: @headers, params: { outcome: "finished", ended_at: (started + 25.minutes).iso8601 }
    assert_equal started + 25.minutes, Time.zone.parse(json["ended_at"])

    post api_v1_focus_sessions_path, headers: @headers, params: { started_at: 1.day.from_now.iso8601 }
    assert_response :created
    assert Time.zone.parse(json["started_at"]) <= Time.current
  end

  test "notifications list unread first, mark read and read all" do
    old, fresh = as_account(@account) do
      [ @account.notifications.create!(kind: "task_due", title: "Old", created_at: 2.days.ago, read_at: 1.day.ago),
        @account.notifications.create!(kind: "routine_due", title: "Fresh", path: "/#{@account.id}/routines/r1/runs/new") ]
    end
    get api_v1_notifications_path, headers: @headers
    assert_equal [ "Fresh", "Old" ], json.map { _1["title"] }
    assert_equal "/#{@account.id}/routines/r1/runs/new", json.first["path"]

    patch api_v1_notification_path(fresh), headers: @headers
    assert json["read_at"]
    patch api_v1_notification_path(old), headers: @headers, params: { read: false }
    assert_nil json["read_at"]

    post read_all_api_v1_notifications_path, headers: @headers
    assert_response :success
    assert json.all? { _1["read_at"] }
    assert_equal 0, @account.notifications.unread.count
  end

  test "native clients sign in with an emailed code and get a device token" do
    assert_enqueued_emails 1 do
      post code_api_v1_session_path, params: { email_address: "phone@aquamarine.test" }
    end
    assert_response :accepted
    code = Identity.find_by(email_address: "phone@aquamarine.test").magic_links.last.code

    post api_v1_session_path, params: { code: "WRONG" }
    assert_response :unauthorized

    post api_v1_session_path, params: { email_address: "phone@aquamarine.test", code: code, device_name: "Pixel" }
    assert_response :created
    token = json["token"]
    assert_nil json["user"], "a new address has no profile yet"
    assert_equal [], json["accounts"]
    assert_equal "Pixel", Session.find_by(token: token).name

    get api_v1_me_path, headers: { "Authorization" => "Bearer #{token}" }
    assert_response :forbidden, "no profile yet"

    post api_v1_profile_path, headers: { "Authorization" => "Bearer #{token}" }, params: { name: "Phone Person", timezone: "AEDT" }
    assert_response :created
    assert_equal "Phone Person", json.dig("user", "name")
    assert_equal "Phone Person's workspace", json["accounts"].sole["name"]
    assert_equal "UTC", User.find(json.dig("user", "id")).timezone, "an unknown timezone falls back"
    post api_v1_profile_path, headers: { "Authorization" => "Bearer #{token}" }, params: { name: "Again" }
    assert_response :conflict

    post api_v1_accounts_path, headers: { "Authorization" => "Bearer #{token}" }, params: { name: "Side project" }
    assert_response :created
    get api_v1_me_path, headers: { "Authorization" => "Bearer #{token}" }
    assert_equal [ "Phone Person's workspace", "Side project" ], json["accounts"].map { _1["name"] }

    post api_v1_session_path, params: { email_address: "phone@aquamarine.test", code: code }
    assert_response :unauthorized, "a code works once"

    delete api_v1_session_path, headers: { "Authorization" => "Bearer #{token}" }
    assert_response :no_content
    assert_nil Session.find_by(token: token)
  end

  test "an existing user signing in from a phone gets their workspaces" do
    link = @identity.magic_links.create!
    post api_v1_session_path, params: { email_address: @identity.email_address, code: link.code }
    assert_response :created
    assert_equal @user.id, json.dig("user", "id")
    assert_equal [ @account.id ], json["accounts"].map { _1["id"] }
  end

  test "the server tells clients which sign-in methods it offers" do
    get api_v1_server_path
    assert_response :success
    assert_equal({ "github" => false, "email" => true }, json["sign_in"])

    with_provider("github") do
      get api_v1_server_path
      assert_equal({ "github" => true, "email" => false }, json["sign_in"])
      post code_api_v1_session_path, params: { email_address: "phone@aquamarine.test" }
      assert_response :accepted, "emailed codes still work where mail is configured"
    end
  end

  test "a browser session works for the api too" do
    sign_in_as(@identity)
    get api_v1_me_path, headers: { "Accept" => "application/json" }
    assert_response :success
  end

  test "search returns matching pages, tasks, projects and routines" do
    as_account(@account) do
      @account.pages.create!(title: "Garden plan", body: "Plant tomatoes")
      @account.pages.create!(title: "Groceries", body: "milk")
      @account.tasks.create!(title: "Water the garden")
      @account.projects.create!(name: "Garden shed")
      @account.routines.create!(name: "Garden walk", days: Routine::DAYS, steps_attributes: [ { name: "Walk", estimated_seconds: 600 } ])
    end
    get api_v1_search_path, headers: @headers, params: { q: "garden" }
    assert_response :success
    assert_equal [ "Garden plan" ], json["pages"].map { _1["title"] }
    assert_not json["pages"].first.key?("body")
    assert_equal [ "Water the garden" ], json["tasks"].map { _1["title"] }
    assert_equal [ "Garden shed" ], json["projects"].map { _1["name"] }
    assert_equal [ "Garden walk" ], json["routines"].map { _1["name"] }

    get api_v1_search_path, headers: @headers, params: { q: "  " }
    assert_response :success
    assert_equal({ "query" => "", "pages" => [], "tasks" => [], "projects" => [], "routines" => [] }, json)
  end

  test "report sums the week's focus, tasks and routines" do
    as_account(@account) do
      project = @account.projects.create!(name: "Writing")
      task = @account.tasks.create!(title: "Draft", project: project, duration_minutes: 30)
      @account.focus_sessions.create!(task: task, started_at: Time.zone.parse("2026-11-03 09:00"), ended_at: Time.zone.parse("2026-11-03 09:30"), planned_minutes: 25)
      @account.focus_sessions.create!(task: task, started_at: Time.zone.parse("2026-11-04 09:00"), ended_at: Time.zone.parse("2026-11-04 09:10"), planned_minutes: 25)
      task.update!(status: "done", completed_at: Time.zone.parse("2026-11-03 10:00"))
      routine = @account.routines.create!(name: "Morning", days: Routine::DAYS, steps_attributes: [ { name: "Shower", estimated_seconds: 600 } ])
      run = routine.start!
      run.update!(started_at: Time.zone.parse("2026-11-05 07:00"))
      run.finish!(now: Time.zone.parse("2026-11-05 07:12"))
    end
    get api_v1_report_path, headers: @headers, params: { date: "2026-11-05" }
    assert_response :success
    assert_equal "2026-11-02", json.dig("week", "start")
    assert_equal "2026-11-08", json.dig("week", "end")
    assert_equal "2026-10-26", json.dig("week", "previous")
    assert_equal "2026-11-09", json.dig("week", "next")
    assert_equal false, json["empty"]
    assert_equal 40, json["focus_minutes"]
    assert_equal 1, json["flow_sessions"]
    assert_equal 1, json["tasks_done"]
    assert_equal 1, json["routines_finished"]
    assert_equal "2026-11-03", json["peak_day"]
    assert_equal 7, json["by_day"].size
    assert_equal({ "date" => "2026-11-03", "focus_minutes" => 30, "flow_sessions" => 1, "tasks_done" => 1 }, json["by_day"][1])
    assert_equal [ { "name" => "Writing", "minutes" => 30, "tasks" => 1 } ], json["by_project"]
    assert_equal "Morning", json["routine_runs"].first["name"]
    assert_equal 720, json["routine_runs"].first["actual_seconds"]

    get api_v1_report_path, headers: @headers, params: { date: "2020-01-01" }
    assert_equal true, json["empty"]
    get api_v1_report_path, headers: @headers, params: { date: "last week" }
    assert_response :bad_request
  end

  test "ask answers from the pages once a model key is set" do
    post api_v1_ask_path, headers: @headers, params: { question: "what should I read" }
    assert_response :forbidden
    assert_equal "ask not set up", json["error"]

    @account.update!(ai_enabled: true, ai_api_key: "sk-ant-test")
    as_account(@account) { @account.pages.create!(title: "Reading list", body: "Read Dune in spring") }
    stub_request(:post, "https://api.anthropic.com/v1/messages")
      .to_return(json_response({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn",
        content: [ { type: "text", text: "Dune. [Reading list]" } ], usage: { input_tokens: 1, output_tokens: 1 } }))
    post api_v1_ask_path, headers: @headers, params: { question: "what should I read" }
    assert_response :success
    assert_equal "Dune. [Reading list]", json["answer"]
    assert_equal [ "Reading list" ], json["sources"].map { _1["title"] }

    post api_v1_ask_path, headers: @headers, params: { question: "" }
    assert_response :unprocessable_entity
    assert_equal "Ask something first.", json["error"]
  end

  test "the api scopes by the chosen workspace and refuses others" do
    _, _, other = create_workspace("other@aquamarine.test")
    mine = as_account(@account) { @account.tasks.create!(title: "Mine") }
    theirs = as_account(other) { other.tasks.create!(title: "Theirs") }

    get api_v1_tasks_path, headers: @headers
    assert_equal [ "Mine" ], json.map { _1["title"] }
    get api_v1_task_path(theirs), headers: @headers
    assert_response :not_found
    patch api_v1_task_path(theirs), headers: @headers, params: { title: "Hijacked" }
    assert_response :not_found
    assert_equal "Theirs", theirs.reload.title
    get api_v1_tasks_path, headers: device_headers(@identity, other)
    assert_response :not_found
    get api_v1_changes_path, headers: @headers, params: { since: 0 }
    assert_equal [ mine.id ], json["changes"].map { _1["record_id"] }.uniq

    project = as_account(other) { other.projects.create!(name: "Their project") }
    post api_v1_tasks_path, headers: @headers, params: { title: "Sneaky", project_id: project.id }
    assert_response :not_found
    their_page = as_account(other) { other.pages.create!(title: "Their notes") }
    post api_v1_projects_path, headers: @headers, params: { name: "Sneaky", page_id: their_page.id }
    assert_response :not_found
    post api_v1_routines_path, headers: @headers, params: { name: "Sneaky", steps_attributes: [ { name: "Peek", page_id: their_page.id } ] }
    assert_response :not_found

    get api_v1_search_path, headers: @headers, params: { q: "Theirs" }
    assert_empty json["tasks"]
  end

  test "an invited member joins without gaining the inviter's other workspaces" do
    friend_identity, friend, friend_account = create_workspace("friend@aquamarine.test")
    spare_identity, _, spare = create_workspace("spare@aquamarine.test")
    spare.add_member(@user)
    post api_v1_settings_invitations_path, headers: @headers, params: { email_address: friend_identity.email_address }
    assert_response :created
    assert_not @account.reload.member?(friend), "an existing user joins only by accepting"

    get api_v1_me_path, headers: device_headers(friend_identity)
    invite = json["invitations"].sole
    assert_equal @account.name, invite["account_name"]
    scoped = friend_identity.sessions.create!(kind: "device", name: "MCP", scopes: %w[read:workspace write:workspace]).token
    post accept_api_v1_invitation_path(invite["id"]), headers: { "Authorization" => "Bearer #{scoped}" }
    assert_response :forbidden
    post accept_api_v1_invitation_path(invite["id"]), headers: device_headers(spare_identity)
    assert_response :not_found
    post accept_api_v1_invitation_path(invite["id"]), headers: device_headers(friend_identity)
    assert_response :success
    assert @account.reload.member?(friend)

    get api_v1_me_path, headers: device_headers(friend_identity)
    assert_empty json["invitations"]
    assert_equal [ @account.id, friend_account.id ].sort, json["accounts"].map { _1["id"] }.sort
    get api_v1_tasks_path, headers: device_headers(friend_identity, spare)
    assert_response :not_found
  end

  test "only the owner deletes a workspace, and everything in it goes" do
    member_identity, member, _ = create_workspace("member@aquamarine.test")
    @account.add_member(member)
    as_account(@account) { @account.tasks.create!(title: "Gone with it") }

    delete api_v1_account_path(@account), headers: device_headers(member_identity, @account)
    assert_response :forbidden
    assert Account.exists?(@account.id)

    delete api_v1_account_path(@account), headers: @headers
    assert_response :no_content
    assert_not Account.exists?(@account.id)
    assert_equal 0, Task.where(account_id: @account.id).count

    get api_v1_me_path, headers: device_headers(@identity)
    assert_response :forbidden
  end
end
