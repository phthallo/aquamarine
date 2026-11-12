# Everything the Today screen needs for one date.
class Day
  attr_reader :account, :date

  def initialize(account, date)
    @account = account
    @date = date
  end

  def range
    from = Time.zone.local(date.year, date.month, date.day)
    from..from.end_of_day
  end

  def scheduled_tasks
    account.tasks.roots.scheduled_on(date).includes(:project, :tags, :subtasks).order(:scheduled_at)
  end

  def due_tasks
    account.tasks.roots.open.unscheduled.where(due_on: date).includes(:project, :tags).ordered
  end

  def overdue_tasks
    account.tasks.roots.overdue(date).includes(:project, :tags).order(:due_on)
  end

  def events
    account.calendar_events.includes(:task, :tags).occurring(range.begin, range.end)
  end

  def routines
    Routine.with_predictions(account.routines.active.ordered).select { |r| r.due_today?(date) }
  end

  def done_tasks
    account.tasks.roots.done.where(completed_at: range).includes(:project).order(:completed_at)
  end

  def inbox_count
    account.tasks.roots.inbox.count
  end

  def next_task(now = Time.current)
    scheduled_tasks.open.detect { |t| t.scheduled_end > now } || due_tasks.first || overdue_tasks.first
  end

  def planned_minutes
    scheduled_tasks.open.sum(&:effective_duration) + events.reject(&:task_id).sum(&:duration_minutes)
  end

  # Items in time order, tasks and external events together.
  def timeline
    (scheduled_tasks.to_a + events.reject(&:task_id)).sort_by { |item| item.is_a?(Task) ? item.scheduled_at : item.starts_at }
  end

  def focus_minutes
    account.focus_sessions.finished.between(range.begin, range.end).sum { |s| s.elapsed / 60 }.round
  end
end
