require "test_helper"

class GoogleCalendarIntegrationTest < ActionDispatch::IntegrationTest
  EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events"

  setup do
    @identity, @user, @account = create_workspace("gcal@aquamarine.test")
    Current.account = @account
  end

  def connect(expires_in: 1.hour)
    @account.connections.create!(provider: "google_calendar", access_token: "ya29.recorded-access-token", refresh_token: "1//recorded-refresh-token",
      expires_at: expires_in.from_now)
  end

  test "oauth uses pkce and the callback stores the refresh token" do
    with_provider(:google_calendar) do
      sign_in_as(@identity)
      post account_settings_connections_path(@account), params: { provider: "google_calendar" }
      query = Rack::Utils.parse_query(URI(response.location).query)
      assert_equal "offline", query["access_type"]
      assert_equal "S256", query["code_challenge_method"]
      assert_equal "https://www.googleapis.com/auth/calendar.events", query["scope"]

      stub_request(:post, "https://oauth2.googleapis.com/token").with(body: hash_including("grant_type" => "authorization_code", "code" => "4/recorded"))
        .to_return(json_response(recorded("google_token")))
      get integrations_callback_path(provider: "google_calendar", code: "4/recorded", state: query["state"])
      assert_redirected_to account_settings_connections_path(@account)
      connection = @account.connection_for("google_calendar")
      assert_equal "1//recorded-refresh-token", connection.refresh_token
      assert_in_delta 3599.seconds.from_now, connection.expires_at, 5
    end
  end

  test "a declined consent screen leaves no connection" do
    with_provider(:google_calendar) do
      sign_in_as(@identity)
      post account_settings_connections_path(@account), params: { provider: "google_calendar" }
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      get integrations_callback_path(provider: "google_calendar", error: "access_denied", state: state)
      assert_redirected_to account_settings_connections_path(@account)
      assert_nil @account.connection_for("google_calendar")
    end
  end

  test "an expired access token is refreshed before use" do
    with_provider(:google_calendar) do
      connection = connect(expires_in: -1.minute)
      refresh = stub_request(:post, "https://oauth2.googleapis.com/token").with(body: hash_including("grant_type" => "refresh_token"))
        .to_return(json_response(recorded("google_token")))
      stub_request(:get, /#{EVENTS}/).to_return(json_response(recorded("google_events_list")))
      Integrations::GoogleCalendar::Sync.new(connection).pull
      assert_requested refresh
      assert connection.reload.expires_at > Time.current
    end
  end

  test "pull creates events, applies cancellations and keeps the sync token" do
    connection = connect
    list = stub_request(:get, /#{EVENTS}\?.*timeMin=/).to_return(json_response(recorded("google_events_list")))
    Integrations::GoogleCalendar::Sync.new(connection).pull
    assert_requested list

    events = @account.calendar_events.order(:starts_at)
    assert_equal [ "Dentist", "Bank holiday" ], events.pluck(:title)
    dentist = events.first
    assert_equal "google", dentist.source
    assert_equal "12 High Street", dentist.location
    assert_equal "https://meet.google.com/abc-defg-hij", dentist.meeting_url
    assert_equal Time.utc(2026, 11, 4, 14, 30), dentist.starts_at
    assert events.last.all_day
    assert_equal "CPjA4r2b5pADEPjA4r2b5pADGAUg0Lz9ggI=", connection.reload.sync_cursor

    incremental = stub_request(:get, /#{EVENTS}\?.*syncToken=CPjA4r2b5pADEPjA4r2b5pADGAUg0Lz9ggI/)
      .to_return(json_response({ kind: "calendar#events", nextSyncToken: "next-token", items: [ { id: "evt_timed_1", status: "cancelled" } ] }))
    Integrations::GoogleCalendar::Sync.new(connection).pull
    assert_requested incremental
    assert_equal [ "Bank holiday" ], @account.calendar_events.pluck(:title)
    assert_equal "next-token", connection.reload.sync_cursor
  end

  test "an expired sync token falls back to a full pull" do
    connection = connect
    connection.update!(sync_cursor: "stale")
    stub_request(:get, /#{EVENTS}\?.*syncToken=stale/).to_return(status: 410, body: { error: { code: 410, message: "Sync token is no longer valid" } }.to_json, headers: { "Content-Type" => "application/json" })
    full = stub_request(:get, /#{EVENTS}\?.*timeMin=/).to_return(json_response(recorded("google_events_list")))
    Integrations::GoogleCalendar::Sync.new(connection).pull
    assert_requested full
    assert_equal 2, @account.calendar_events.count
  end

  test "pulled events do not get pushed back" do
    connection = connect
    stub_request(:get, /#{EVENTS}/).to_return(json_response(recorded("google_events_list")))
    assert_no_enqueued_jobs only: Integrations::PushJob do
      Integrations::GoogleCalendar::Sync.new(connection).pull
    end
  end

  test "scheduling a task inserts an event, rescheduling patches it, finishing deletes it" do
    connection = connect
    insert = stub_request(:post, EVENTS).with { |req| JSON.parse(req.body)["summary"] == "Write the release notes" }
      .to_return(json_response(recorded("google_event_insert")))
    task = @account.tasks.create!(title: "Write the release notes", scheduled_at: Time.utc(2026, 11, 3, 9, 30), duration_minutes: 45)
    perform_enqueued_jobs only: Integrations::PushJob
    assert_requested insert
    link = connection.link_for(task)
    assert_equal "evt_pushed_1", link.external_id

    patch_req = stub_request(:patch, "#{EVENTS}/evt_pushed_1").with { |req| JSON.parse(req.body).dig("start", "dateTime").start_with?("2026-11-04T09:30") }
      .to_return(json_response(recorded("google_event_insert")))
    task.update!(scheduled_at: Time.utc(2026, 11, 4, 9, 30))
    perform_enqueued_jobs only: Integrations::PushJob
    assert_requested patch_req

    del = stub_request(:delete, "#{EVENTS}/evt_pushed_1").to_return(status: 204)
    task.complete!
    perform_enqueued_jobs only: Integrations::PushJob
    assert_requested del
    assert_nil connection.link_for(task)
  end

  test "push stays off when the setting is off" do
    connection = connect
    connection.update_setting!("push_tasks", false)
    @account.tasks.create!(title: "Local", scheduled_at: Time.utc(2026, 11, 3, 9, 30))
    perform_enqueued_jobs only: Integrations::PushJob
    assert_not_requested :post, EVENTS
  end

  test "moving the event in google moves the task here" do
    connection = connect
    task = @account.tasks.create!(title: "Moved remotely", scheduled_at: Time.utc(2026, 11, 3, 9, 30), duration_minutes: 30)
    connection.sync_links.create!(record: task, external_id: "evt_pushed_1")
    stub_request(:get, /#{EVENTS}/).to_return(json_response({ kind: "calendar#events", nextSyncToken: "t", items: [
      { id: "evt_pushed_1", status: "confirmed", summary: "Moved remotely", start: { dateTime: "2026-11-03T13:00:00Z" }, end: { dateTime: "2026-11-03T14:00:00Z" } }
    ] }))
    Integrations::GoogleCalendar::Sync.new(connection).pull
    task.reload
    assert_equal Time.utc(2026, 11, 3, 13), task.scheduled_at
    assert_equal 60, task.duration_minutes
  end

  test "push notifications are accepted only with the stored channel token" do
    connection = connect
    connection.update!(settings: { "channel_id" => "chan-1", "channel_token" => "tok-1" })
    headers = { "X-Goog-Channel-ID" => "chan-1", "X-Goog-Channel-Token" => "tok-1", "X-Goog-Resource-ID" => "res-1", "X-Goog-Resource-State" => "exists", "X-Goog-Message-Number" => "7" }
    post integrations_google_calendar_notifications_path, headers: headers
    assert_response :success
    assert_equal 1, InboundEvent.where(provider: "google_calendar").count

    post integrations_google_calendar_notifications_path, headers: headers.merge("X-Goog-Channel-Token" => "wrong")
    assert_response :unauthorized

    post integrations_google_calendar_notifications_path, headers: headers.merge("X-Goog-Resource-State" => "sync")
    assert_response :success
    assert_equal 1, InboundEvent.where(provider: "google_calendar").count
  end
end
