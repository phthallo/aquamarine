class WeeklyReport
  attr_reader :account, :week

  def initialize(account, anchor)
    @account = account
    @week = Week.new(account, anchor)
  end

  def range
    from = Time.zone.local(week.start.year, week.start.month, week.start.day)
    from..(from + 7.days)
  end

  def sessions
    @sessions ||= account.focus_sessions.finished.between(range.begin, range.end).includes(task: :project).to_a
  end

  def flow_sessions
    sessions.select(&:flow?)
  end

  def focus_minutes
    (sessions.sum(&:elapsed) / 60).round
  end

  def completed_tasks
    @completed ||= account.tasks.done.where(completed_at: range).includes(:project).to_a
  end

  def task_minutes
    completed_tasks.sum(&:effective_duration)
  end

  def by_day
    week.dates.map do |date|
      day_sessions = sessions.select { |s| s.started_at.in_time_zone.to_date == date }
      [ date, (day_sessions.sum(&:elapsed) / 60).round, day_sessions.count(&:flow?), completed_tasks.count { |t| t.completed_at.in_time_zone.to_date == date } ]
    end
  end

  def peak_day
    by_day.max_by { |(_, minutes, _, _)| minutes }&.then { |(date, minutes, _, _)| minutes.positive? ? date : nil }
  end

  def by_project
    completed_tasks.group_by { |t| t.project&.name || "No project" }
      .map { |name, tasks| [ name, tasks.sum(&:effective_duration), tasks.size ] }
      .sort_by { |(_, minutes, _)| -minutes }
  end

  def routine_runs
    account.routine_runs.where(status: "finished", finished_at: range).includes(:routine)
  end

  # Flow efficiency: flow time as a share of the planned work time in the week.
  def flow_efficiency
    work_minutes = week.dates.count { |d| account.work_day?(d) } * ((account.work_end.to_i - account.work_start.to_i) * 60)
    return 0 if work_minutes.zero?
    ((flow_sessions.sum(&:elapsed) / 60) / work_minutes.to_f * 100).round
  end

  def empty?
    sessions.empty? && completed_tasks.empty? && routine_runs.none?
  end
end
