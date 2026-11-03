require "test_helper"

class PlannerTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("pat@aquamarine.test")
    Current.account = @account
    @date = Time.zone.today + 1
  end

  test "fills the free time around events, priority first" do
    start, _ = @account.work_window(@date)
    @account.calendar_events.create!(title: "Standup", starts_at: start, ends_at: start + 1.hour)
    low = @account.tasks.create!(title: "Low", duration_minutes: 30)
    high = @account.tasks.create!(title: "High", duration_minutes: 60, priority: 3)
    later = @account.tasks.create!(title: "Later", due_on: @date + 3)

    Planner.new(@account, @date).plan!

    assert_equal start + 65.minutes, high.reload.scheduled_at
    assert_equal start + 130.minutes, low.reload.scheduled_at
    assert_nil later.reload.scheduled_at
    assert_equal "planned", high.status
  end

  test "stops when the work day is full" do
    @account.update!(work_start: "09:00", work_end: "10:00")
    start, _ = @account.work_window(@date)
    first = @account.tasks.create!(title: "Fits", duration_minutes: 50)
    second = @account.tasks.create!(title: "Does not", duration_minutes: 30)
    Planner.new(@account, @date).plan!
    assert_equal start, first.reload.scheduled_at
    assert_nil second.reload.scheduled_at
  end
end
