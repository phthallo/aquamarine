# Fills the free time between work start and work end on one day with
# unscheduled open tasks, highest priority first, nearest due date first.
# Deterministic; no model call.
class Planner
  GAP = 5.minutes

  def initialize(account, date)
    @account = account
    @date = date
  end

  def plan!
    day = Day.new(@account, @date)
    work_start, work_end = @account.work_window(@date)
    cursor = [ work_start, Time.current.change(sec: 0) ].max if @date == Time.zone.today
    cursor ||= work_start
    busy = day.timeline.map { |item| item.is_a?(Task) ? [ item.scheduled_at, item.scheduled_end ] : [ item.starts_at, item.ends_at ] }
    candidates.each_with_object(0) do |task, count|
      slot = free_slot(cursor, work_end, busy, task.effective_duration.minutes) or next
      task.schedule!(slot)
      busy << [ slot, slot + task.effective_duration.minutes ]
      cursor = slot + task.effective_duration.minutes + GAP
      count += 1 if true
    end.then { |_| busy.size - day.timeline.size }
  end

  private

  def candidates
    @account.tasks.roots.open.unscheduled.where("due_on IS NULL OR due_on <= ?", @date)
      .order(priority: :desc, due_on: :asc, position: :asc).limit(30)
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
