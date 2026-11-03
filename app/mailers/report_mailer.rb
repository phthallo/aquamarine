class ReportMailer < ApplicationMailer
  def daily(user, account, date)
    Current.account = account
    @account = account
    @day = Day.new(account, date)
    mail to: user.email_address, subject: "#{date.strftime('%A')}: #{@day.done_tasks.size} done, #{@day.focus_minutes} min focused"
  end

  def weekly(user, account, date)
    Current.account = account
    @account = account
    @report = WeeklyReport.new(account, date)
    mail to: user.email_address, subject: "Your week: #{@report.flow_sessions.size} flow sessions, #{@report.completed_tasks.size} tasks done"
  end
end
