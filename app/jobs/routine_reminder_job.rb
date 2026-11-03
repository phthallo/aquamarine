# Every few minutes: a routine with a finish-by time that is due today gets one
# notification when its predicted start time arrives.
class RoutineReminderJob < ApplicationJob
  def perform
    Account.where.not(onboarded_at: nil).find_each do |account|
      next unless account.routine_reminders
      Current.account = account
      today = Time.zone.today
      account.routines.active.where.not(finish_by: nil).each do |routine|
        next unless routine.due_today?(today)
        finish = Time.zone.now.change(hour: routine.finish_by.hour, min: routine.finish_by.min)
        start_at = finish - routine.required_predicted_seconds.seconds
        next unless start_at <= Time.zone.now && start_at > 10.minutes.ago
        next if account.notifications.where(kind: "routine_due", created_at: Time.zone.now.all_day).where("title LIKE ?", "#{routine.name}%").exists?
        account.notifications.create!(kind: "routine_due", title: "#{routine.name}: start now to finish by #{finish.strftime('%H:%M')}",
          path: Rails.application.routes.url_helpers.new_account_routine_run_path(account, routine))
      end
    ensure
      Current.reset
    end
  end
end
