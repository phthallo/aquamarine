# Runs hourly; sends each account its daily report once the workday has ended
# in that account's timezone, and posts the next day's plan to Slack.
class DailyReportJob < ApplicationJob
  def perform
    Account.where.not(onboarded_at: nil).find_each do |account|
      Current.account = account
      now = Time.zone.now
      next unless now.hour == account.work_end.to_i
      day = Day.new(account, now.to_date)
      if account.daily_report_email
        account.users.each { |user| ReportMailer.daily(user, account, day.date).deliver_later }
      end
      if (slack = account.connection_for("slack"))&.connected?
        Integrations::Slack::Sync.new(slack).post_daily_plan(Day.new(account, now.to_date + 1))
      end
    ensure
      Current.reset
    end
  end
end
