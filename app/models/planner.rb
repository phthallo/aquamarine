# Fills the free time between work start and work end on each day from
# `from` to `to` with unscheduled open tasks, highest priority first, nearest
# due date first, undated last. Each task takes the earliest day it fits;
# days already past are skipped. Deterministic; no model call.
class Planner
  GAP = 5.minutes

  def initialize(account, from, to = from)
    @account = account
    @from = from
    @to = to
  end

  def plan!
    days = (([ @from, Time.zone.today ].max)..@to).map { |date| open_day(date) }
    candidates.count do |task|
      minutes = task.effective_duration.minutes
      slot = nil
      day = days.find { |d| slot = free_slot(d[:cursor], d[:end], d[:busy], minutes) } or next false
      task.schedule!(slot)
      day[:busy] << [ slot, slot + minutes ]
      day[:cursor] = slot + minutes + GAP
      true
    end
  end

  private

  def open_day(date)
    work_start, work_end = @account.work_window(date)
    cursor = date == Time.zone.today ? [ work_start, Time.current.change(sec: 0) ].max : work_start
    busy = Day.new(@account, date).timeline.map { |item| item.is_a?(Task) ? [ item.scheduled_at, item.scheduled_end ] : [ item.starts_at, item.ends_at ] }
    { cursor: cursor, end: work_end, busy: busy }
  end

  def candidates
    @account.tasks.roots.open.unscheduled
      .order(priority: :desc).order(Task.arel_table[:due_on].asc.nulls_last).order(position: :asc)
  end

  def free_slot(from, until_time, busy, duration)
    cursor = from
    sorted = busy.sort_by(&:first)
    loop do
      finish = cursor + duration
      return nil if finish > until_time
      clash = sorted.detect { |(s, e)| s < finish && e > cursor }
      return cursor unless clash
      cursor = clash.last + GAP
    end
  end
end
