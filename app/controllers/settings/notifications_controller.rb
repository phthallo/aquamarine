class Settings::NotificationsController < Settings::BaseController
  def show
    @account = Current.account
  end

  def update
    @account = Current.account
    save_preferences(params.fetch(:account, {}).permit(:daily_report_email, :weekly_report_email, :routine_reminders,
      :routine_halfway_cue, :sync_interval_minutes))
  end
end
