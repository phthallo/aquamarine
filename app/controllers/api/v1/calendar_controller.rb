class Api::V1::CalendarController < Api::V1::BaseController
  MAX_DAYS = 31

  # Events and tasks per day for a date range, as the week calendar shows
  # them. Without parameters: the current week in the workspace's timezone.
  def show
    from = params[:from].present? ? Date.parse(params[:from]) : Week.new(account, Time.zone.today).start
    to = params[:to].present? ? Date.parse(params[:to]) : from + 6
    to = from if to < from
    to = from + MAX_DAYS - 1 if to - from >= MAX_DAYS
    render json: {
      from: from,
      to: to,
      today: Time.zone.today,
      hours: Week.new(account, from).hours,
      days: (from..to).map { |date| day_json(Day.new(account, date)) }
    }
  rescue Date::Error
    render json: { error: "dates must be YYYY-MM-DD" }, status: :bad_request
  end

  private

  def day_json(day)
    {
      date: day.date,
      events: day.events.map { serialize(_1) },
      scheduled: day.scheduled_tasks.map { serialize(_1) },
      due: day.due_tasks.map { serialize(_1) }
    }
  end
end
