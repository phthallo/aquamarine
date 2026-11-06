require "test_helper"

class PlannerTest < ActiveSupport::TestCase
  setup do
    _, _, @account = create_workspace("pat@aquamarine.test")
    Current.account = @account
    @date = Time.zone.today + 1
  end

  test "fills the free time around events, priority then due date, undated last" do
    start, _ = @account.work_window(@date)
    @account.calendar_events.create!(title: "Standup", starts_at: start, ends_at: start + 1.hour)
    undated = @account.tasks.create!(title: "Undated", duration_minutes: 30)
    high = @account.tasks.create!(title: "High", duration_minutes: 60, priority: 3)
    later = @account.tasks.create!(title: "Later", duration_minutes: 30, due_on: @date + 3)

    Planner.new(@account, @date).plan!

    assert_equal start + 65.minutes, high.reload.scheduled_at
    assert_equal start + 130.minutes, later.reload.scheduled_at
    assert_equal start + 165.minutes, undated.reload.scheduled_at
    assert_equal "planned", high.status
  end

  test "moves to the next day of the range when a day is full" do
    @account.update!(work_start: "09:00", work_end: "10:00")
    first = @account.tasks.create!(title: "Fits", duration_minutes: 50)
    second = @account.tasks.create!(title: "Next day", duration_minutes: 30)
    third = @account.tasks.create!(title: "Too long", duration_minutes: 90)

    assert_equal 2, Planner.new(@account, @date, @date + 1).plan!
    assert_equal @account.work_window(@date).first, first.reload.scheduled_at
    assert_equal @account.work_window(@date + 1).first, second.reload.scheduled_at
    assert_nil third.reload.scheduled_at
  end
end
