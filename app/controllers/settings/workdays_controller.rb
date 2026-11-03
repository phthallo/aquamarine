class Settings::WorkdaysController < Settings::BaseController
  def show
    @account = Current.account
  end

  def update
    @account = Current.account
    save_preferences(params.fetch(:account, {}).permit(:timezone, :work_start, :work_end, :week_start, :time_format,
      :focus_minutes, :break_minutes, :default_task_minutes, :inbox_zero_required, work_days: []))
  end
end
