require "test_helper"

class RoutineReminderJobTest < ActiveSupport::TestCase
  test "a routine whose name holds LIKE wildcards still gets its reminder" do
    _, _, account = create_workspace("rem@aquamarine.test")
    account.update!(onboarded_at: Time.current, routine_reminders: true)
    travel_to Time.zone.local(2026, 11, 16, 8, 0) do
      Current.account = account
      [ "Gym", "G%" ].each do |name|
        account.routines.create!(name: name, days: Routine::DAYS, finish_by: "08:09",
          steps_attributes: [ { name: "Go", estimated_seconds: 600 } ])
      end
      RoutineReminderJob.perform_now
      assert_equal [ "G%", "Gym" ], account.notifications.where(kind: "routine_due").map { _1.title.split(":").first }.sort
    end
  end
end
