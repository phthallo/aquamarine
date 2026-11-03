class WeeklyReportJob < ApplicationJob
  def perform
    Account.where.not(onboarded_at: nil).find_each do |account|
      next unless account.weekly_report_email
      Current.account = account
      now = Time.zone.now
      next unless now.sunday? && now.hour == 18
      account.users.each { |user| ReportMailer.weekly(user, account, now.to_date).deliver_later }
    ensure
      Current.reset
    end
  end
end
