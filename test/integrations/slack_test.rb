require "test_helper"

class SlackIntegrationTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("slack@aquamarine.test")
    Current.account = @account
  end

  def connect
    @account.connections.create!(provider: "slack", access_token: "xoxb-recorded-bot-token", secondary_token: "xoxp-recorded-user-token",
      external_account_id: "T0TEAM", external_account_name: "Recorded Workspace", settings: { "bot_user_id" => "U0BOT", "user_id" => "U0USER" })
  end

  test "oauth callback exchanges the code and stores both tokens" do
    with_provider(:slack) do
      sign_in_as(@identity)
      start_oauth("slack", @account, @user)
      state = Rack::Utils.parse_query(URI(response.location).query)["state"]
      assert_match "scope=chat%3Awrite", response.location

      stub_request(:post, "https://slack.com/api/oauth.v2.access").with(body: hash_including("code" => "recorded-code"))
        .to_return(json_response(recorded("slack_oauth_access")))
      get integrations_callback_path(provider: "slack", code: "recorded-code", state: state)
      assert_redirected_to account_app_path(@account)

      connection = @account.connection_for("slack")
      assert connection.connected?
      assert_equal "xoxb-recorded-bot-token", connection.access_token
      assert_equal "xoxp-recorded-user-token", connection.secondary_token
      assert_equal "T0TEAM", connection.external_account_id
      assert_equal "U0USER", connection.setting("user_id")
      assert_enqueued_with job: Integrations::SyncJob
    end
  end

  test "a callback with the wrong state is refused" do
    with_provider(:slack) do
      sign_in_as(@identity)
      start_oauth("slack", @account, @user)
      get integrations_callback_path(provider: "slack", code: "x", state: "forged")
      assert_redirected_to accounts_path
      assert_nil @account.connection_for("slack")
    end
  end

  test "pull turns messages with the capture emoji into tasks, once" do
    connection = connect
    stub_request(:post, "https://slack.com/api/reactions.list").to_return(json_response(recorded("slack_reactions_list")))
    stub_request(:post, "https://slack.com/api/chat.getPermalink")
      .to_return(json_response({ ok: true, permalink: "https://recorded.slack.com/archives/C0GENERAL/p1762160400000100" }))

    assert_difference "@account.tasks.count", 1 do
      Integrations::Slack::Sync.new(connection).pull
    end
    task = @account.tasks.last
    assert_equal "Can someone review the release notes before Friday?", task.title
    assert_includes task.notes, "https://recorded.slack.com/archives/C0GENERAL/p1762160400000100"
    assert_equal "C0GENERAL:1762160400.000100", connection.link_for(task).external_id
    assert connection.reload.last_synced_at

    assert_no_difference "@account.tasks.count" do
      Integrations::Slack::Sync.new(connection).pull
    end
  end

  test "pull honours the emoji chosen in settings" do
    connection = connect
    connection.update_setting!("emoji", ":eyes:")
    stub_request(:post, "https://slack.com/api/reactions.list").to_return(json_response(recorded("slack_reactions_list")))
    stub_request(:post, "https://slack.com/api/chat.getPermalink").to_return(json_response({ ok: true, permalink: "https://x" }))
    Integrations::Slack::Sync.new(connection).pull
    assert_equal [ "Lunch?" ], @account.tasks.pluck(:title)
  end

  test "completing a captured task replies in its thread" do
    connection = connect
    task = @account.tasks.create!(title: "Captured")
    connection.sync_links.create!(record: task, external_id: "C0GENERAL:1762160400.000100")
    post = stub_request(:post, "https://slack.com/api/chat.postMessage")
      .with(body: hash_including("channel" => "C0GENERAL", "thread_ts" => "1762160400.000100", "text" => "Done: Captured"))
      .to_return(json_response(recorded("slack_chat_post_message")))

    task.complete!
    perform_enqueued_jobs only: Integrations::PushJob
    assert_requested post
    assert connection.link_for(task).reload.pushed_at
  end

  test "the reply stays off when the setting is off" do
    connection = connect
    connection.update_setting!("reply_on_done", false)
    task = @account.tasks.create!(title: "Quiet")
    connection.sync_links.create!(record: task, external_id: "C0GENERAL:1")
    task.complete!
    perform_enqueued_jobs only: Integrations::PushJob
    assert_not_requested :post, "https://slack.com/api/chat.postMessage"
  end

  test "the daily plan posts to the chosen channel" do
    connection = connect
    connection.update_setting!("plan_channel", "#plans")
    @account.tasks.create!(title: "Write", scheduled_at: Time.zone.parse("2026-11-03 09:30"))
    post = stub_request(:post, "https://slack.com/api/chat.postMessage").with(body: hash_including("channel" => "#plans"))
      .to_return(json_response(recorded("slack_chat_post_message")))
    Integrations::Slack::Sync.new(connection).post_daily_plan(Day.new(@account, Date.new(2026, 11, 3)))
    assert_requested post
  end

  test "events endpoint answers the url challenge and verifies signatures" do
    with_provider(:slack) do
      body = { type: "url_verification", challenge: "recorded-challenge" }.to_json
      post integrations_slack_events_path, params: body, headers: signed_headers(body)
      assert_response :success
      assert_equal "recorded-challenge", response.body

      post integrations_slack_events_path, params: body, headers: signed_headers(body).merge("X-Slack-Signature" => "v0=bad")
      assert_response :unauthorized

      post integrations_slack_events_path, params: body, headers: signed_headers(body, at: 10.minutes.ago)
      assert_response :unauthorized
    end
  end

  test "a reaction event captures the message for the matching workspace" do
    connection = connect
    with_provider(:slack) do
      body = { type: "event_callback", team_id: "T0TEAM", event_id: "Ev0001",
               event: { type: "reaction_added", reaction: "white_check_mark", user: "U0USER", item: { type: "message", channel: "C0GENERAL", ts: "1762170000.000300" } } }.to_json
      stub_request(:post, "https://slack.com/api/conversations.history").to_return(json_response(recorded("slack_conversations_history")))
      stub_request(:post, "https://slack.com/api/chat.getPermalink").to_return(json_response({ ok: true, permalink: "https://x" }))

      post integrations_slack_events_path, params: body, headers: signed_headers(body)
      assert_response :success
      perform_enqueued_jobs only: Integrations::ProcessInboundEventJob
      assert_equal [ "Book the venue for the offsite" ], @account.tasks.pluck(:title)
      assert InboundEvent.find_by(external_id: "Ev0001").processed_at

      post integrations_slack_events_path, params: body, headers: signed_headers(body)
      perform_enqueued_jobs only: Integrations::ProcessInboundEventJob
      assert_equal 1, @account.tasks.count, "a redelivered event is processed once"
      assert_equal connection, @account.connection_for("slack")
    end
  end

  test "a slash command adds to the inbox" do
    connect
    with_provider(:slack) do
      body = { command: "/aquamarine", text: "Buy stamps tomorrow", team_id: "T0TEAM", user_id: "U0USER", trigger_id: "Tr0001" }.to_query
      post integrations_slack_commands_path, params: body, headers: signed_headers(body).merge("Content-Type" => "application/x-www-form-urlencoded")
      assert_response :success
      assert_equal "ephemeral", json["response_type"]
      perform_enqueued_jobs only: Integrations::ProcessInboundEventJob
      task = @account.tasks.sole
      assert_equal "Buy stamps", task.title
      assert_equal Time.zone.today + 1, task.due_on

      other = { command: "/aquamarine", text: "Someone else's note", team_id: "T0TEAM", user_id: "U0OTHER", trigger_id: "Tr0002" }.to_query
      post integrations_slack_commands_path, params: other, headers: signed_headers(other).merge("Content-Type" => "application/x-www-form-urlencoded")
      perform_enqueued_jobs only: Integrations::ProcessInboundEventJob
      assert_equal [ "Buy stamps" ], @account.tasks.pluck(:title), "a teammate's command does not reach this workspace"
    end
  end

  test "a provider error during sync marks the connection and notifies" do
    connection = connect
    stub_request(:post, "https://slack.com/api/reactions.list").to_return(json_response({ ok: false, error: "invalid_auth" }))
    Integrations::SyncJob.perform_now(connection)
    assert_equal "error", connection.reload.status
    assert_match "invalid_auth", connection.last_error
    assert_equal "sync_error", @account.notifications.sole.kind
  end

  private

  def signed_headers(body, at: Time.now)
    ts = at.to_i.to_s
    secret = Aquamarine.provider(:slack)[:signing_secret]
    { "Content-Type" => "application/json", "X-Slack-Request-Timestamp" => ts,
      "X-Slack-Signature" => "v0=" + OpenSSL::HMAC.hexdigest("SHA256", secret, "v0:#{ts}:#{body}") }
  end
end
