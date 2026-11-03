require "test_helper"

class AccountPreferencesTest < ActiveSupport::TestCase
  setup { _, _, @account = create_workspace("pref@aquamarine.test") }

  test "defaults apply until a value is written" do
    assert_equal "system", @account.theme
    assert_equal 25, @account.focus_minutes
    assert_equal %w[monday tuesday wednesday thursday friday], @account.work_days
  end

  test "values are cast and saved in the preferences column" do
    @account.update!(theme: "dark", focus_minutes: "50", routine_reminders: "0", work_days: [ "", "monday" ], custom_css: "body{}")
    @account.reload
    assert_equal "dark", @account.theme
    assert_equal 50, @account.focus_minutes
    assert_equal false, @account.routine_reminders
    assert_equal [ "monday" ], @account.work_days
    assert_equal "body{}", @account.custom_css
  end

  test "unknown choices are rejected" do
    @account.theme = "neon"
    assert_not @account.valid?
    @account.theme = "light"
    @account.focus_minutes = 2
    assert_not @account.valid?
  end

  test "work window uses the workspace time zone" do
    @account.update!(timezone: "Europe/London", work_start: "09:30")
    from, to = @account.work_window(Date.new(2026, 7, 1))
    assert_equal "2026-07-01T09:30:00+01:00", from.iso8601
    assert_equal "2026-07-01T17:00:00+01:00", to.iso8601
  end
end
