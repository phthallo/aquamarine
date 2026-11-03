class Api::V1::TodaysController < Api::V1::BaseController
  def show
    date = params[:date].present? ? Date.parse(params[:date]) : Time.zone.today
    day = Day.new(account, date)
    render json: {
      date: date,
      scheduled: day.scheduled_tasks.map { serialize(_1) },
      due: day.due_tasks.map { serialize(_1) },
      overdue: day.overdue_tasks.map { serialize(_1) },
      events: day.events.map { serialize(_1) },
      routines: day.routines.map { serialize(_1) },
      inbox_count: day.inbox_count,
      next_task: day.next_task&.then { serialize(_1) }
    }
  end
end
