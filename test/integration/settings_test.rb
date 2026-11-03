require "test_helper"

class SettingsTest < ActionDispatch::IntegrationTest
  setup do
    @identity, @user, @account = create_workspace("set@aquamarine.test")
    sign_in_as(@identity)
  end

  test "appearance choices render on the html element and custom css is inlined" do
    patch account_settings_appearance_path(@account), params: { account: { theme: "dark", accent: "rose", font: "serif", density: "compact",
      start_page: "inbox", custom_css: ".sidebar { background: #123; }", sidebar_sections: %w[today inbox pages] } }
    assert_redirected_to account_settings_appearance_path(@account)
    get account_today_path(@account)
    assert_select "html[data-theme=dark][data-accent=rose][data-font=serif][data-density=compact]"
    assert_select "style", /\.sidebar \{ background: #123; \}/
    assert_select ".sidebar nav a", text: "Pages"
    assert_select ".sidebar nav a", text: "Calendar", count: 0
    get account_start_path(@account)
    assert_redirected_to account_inbox_path(@account)
  end

  test "an invalid choice shows the form again" do
    patch account_settings_appearance_path(@account), params: { account: { theme: "neon" } }
    assert_response :unprocessable_entity
    assert_equal "system", @account.reload.theme
  end

  test "custom css cannot break out of its style tag" do
    patch account_settings_appearance_path(@account), params: { account: { custom_css: "</style><script>alert(1)</script>" } }
    get account_today_path(@account)
    assert_no_match "<script>alert(1)</script>", response.body
  end

  test "workday and notification preferences save" do
    patch account_settings_workday_path(@account), params: { account: { timezone: "Europe/London", work_start: "08:30", work_end: "16:30",
      week_start: "sunday", time_format: "12h", focus_minutes: 50, work_days: %w[monday tuesday] } }
    assert_redirected_to account_settings_workday_path(@account)
    @account.reload
    assert_equal "Europe/London", @account.timezone
    assert_equal 50, @account.focus_minutes
    assert_equal %w[monday tuesday], @account.work_days

    patch account_settings_notifications_path(@account), params: { account: { daily_report_email: "1", weekly_report_email: "0", routine_reminders: "0", sync_interval_minutes: 30 } }
    @account.reload
    assert @account.daily_report_email
    assert_not @account.weekly_report_email
    assert_equal 30, @account.sync_interval_minutes
  end

  test "profile updates name and time zone" do
    patch account_settings_profile_path(@account), params: { user: { name: "Renamed", timezone: "Asia/Tokyo" } }
    assert_equal "Renamed", @user.reload.name
    assert_equal "Asia/Tokyo", @user.timezone
  end

  test "device tokens are shown once and can be revoked" do
    post account_settings_devices_path(@account), params: { name: "Laptop" }
    follow_redirect!
    device = @identity.sessions.devices.find_by!(name: "Laptop")
    assert_match device.token, response.body
    get account_settings_devices_path(@account)
    assert_no_match device.token, response.body
    delete account_settings_device_path(@account, device)
    assert_not Session.exists?(device.id)
  end

  test "webhooks are added, paused and removed" do
    post account_settings_webhooks_path(@account), params: { webhook: { url: "https://hooks.example.test/in", events: %w[task.created] } }
    webhook = @account.webhooks.find_by!(url: "https://hooks.example.test/in")
    get account_settings_webhooks_path(@account)
    assert_match webhook.secret, response.body
    patch account_settings_webhook_path(@account, webhook)
    assert_not webhook.reload.enabled
    delete account_settings_webhook_path(@account, webhook)
    assert_not Webhook.exists?(webhook.id)
    post account_settings_webhooks_path(@account), params: { webhook: { url: "javascript:alert(1)", events: %w[task.created] } }
    assert_response :unprocessable_entity
  end

  test "tags rename and merge case" do
    tag = as_account(@account) { @account.tags.create!(name: "Work Stuff") }
    assert_equal "work-stuff", tag.name
    patch account_settings_tag_path(@account, tag), params: { tag: { name: "work", color: "teal" } }
    assert_equal [ "work", "teal" ], tag.reload.slice(:name, :color).values
    delete account_settings_tag_path(@account, tag)
    assert_not Tag.exists?(tag.id)
  end

  test "export returns the workspace as json" do
    as_account(@account) { @account.tasks.create!(title: "Exported", tag_names: "x"); @account.pages.create!(title: "Note") }
    get account_settings_export_path(@account, format: :json)
    assert_response :success
    assert_equal "Exported", json["tasks"].first["title"]
    assert_equal [ "x" ], json["tasks"].first["tags"]
    assert_equal "Note", json["pages"].first["title"]
    get account_settings_export_path(@account)
    assert_response :success
  end

  test "members: invitations go out by email and are accepted on first sign in" do
    assert_enqueued_emails 1 do
      post account_settings_members_path(@account), params: { email_address: "friend@aquamarine.test" }
    end
    invitation = @account.invitations.find_by!(email_address: "friend@aquamarine.test")
    sign_out
    friend = Identity.create!(email_address: "friend@aquamarine.test")
    sign_in_as(friend)
    post profile_path, params: { user: { name: "Friend", timezone: "UTC" } }
    assert invitation.reload.accepted_at
    assert @account.reload.member?(friend.user)
  end

  test "members cannot invite or remove unless they manage the workspace" do
    other = Identity.create!(email_address: "other@aquamarine.test")
    other_user = User.create!(identity: other, name: "Other", timezone: "UTC")
    @account.add_member(other_user)
    sign_out
    sign_in_as(other)
    post account_settings_members_path(@account), params: { email_address: "x@aquamarine.test" }
    assert_redirected_to account_root_path(@account)
    assert_empty @account.invitations
  end

  test "connections list every provider and say when the server has no credentials" do
    get account_settings_connections_path(@account)
    assert_response :success
    assert_select "h3", /Slack/
    assert_select "h3", /Google Calendar/
    assert_select "h3", /Todoist/
    assert_match(/not set up on this server/i, response.body)
    post account_settings_connections_path(@account), params: { provider: "slack" }
    assert_redirected_to account_settings_connections_path(@account)
    assert_match(/not configured/, flash[:alert])
  end

  test "connect starts the provider's oauth flow when credentials exist" do
    with_provider(:todoist) do
      post account_settings_connections_path(@account), params: { provider: "todoist" }
      assert_response :redirect
      assert_match %r{\Ahttps://app\.todoist\.com/oauth/authorize\?}, response.location
      assert_match "code_challenge_method=S256", response.location
    end
  end

  test "per connection settings save and disconnect removes the connection" do
    connection = as_account(@account) { @account.connections.create!(provider: "todoist", access_token: "t", external_account_name: "Me") }
    patch account_settings_connection_path(@account, "todoist"), params: { settings: { push_tasks: "0" } }
    assert_equal "0", connection.reload.settings["push_tasks"]
    assert_equal false, Integrations.setting(connection, "push_tasks")
    post sync_account_settings_connection_path(@account, "todoist")
    assert_enqueued_with job: Integrations::SyncJob
    delete account_settings_connection_path(@account, "todoist")
    assert_not Connection.exists?(connection.id)
  end
end
