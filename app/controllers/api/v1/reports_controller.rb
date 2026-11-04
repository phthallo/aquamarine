class Api::V1::ReportsController < Api::V1::BaseController
  # The week's figures as the report page shows them. Without a date: the
  # current week in the workspace's timezone.
  def show
    anchor = params[:date].present? ? Date.parse(params[:date]) : Time.zone.today
    report = WeeklyReport.new(account, anchor)
    runs = report.routine_runs.to_a
    render json: {
      week: { start: report.week.start, end: report.week.start + 6, previous: report.week.previous, next: report.week.next },
      empty: report.empty?,
      focus_minutes: report.focus_minutes,
      flow_sessions: report.flow_sessions.size,
      tasks_done: report.completed_tasks.size,
      flow_efficiency: report.flow_efficiency,
      routines_finished: runs.size,
      peak_day: report.peak_day,
      by_day: report.by_day.map { |(date, minutes, flows, done)| { date: date, focus_minutes: minutes, flow_sessions: flows, tasks_done: done } },
      by_project: report.by_project.map { |(name, minutes, count)| { name: name, minutes: minutes, tasks: count } },
      routine_runs: runs.map do |run|
        { id: run.id, routine_id: run.routine_id, name: run.routine.name, icon: run.routine.icon, finished_at: run.finished_at, actual_seconds: run.actual_seconds }
      end
    }
  rescue Date::Error
    render json: { error: "date must be YYYY-MM-DD" }, status: :bad_request
  end
end
