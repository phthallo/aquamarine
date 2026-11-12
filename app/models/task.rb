class Task < ApplicationRecord
  include AccountScoped
  include Tracked
  include Taggable
  include Synced

  STATUSES = %w[inbox planned done].freeze
  BOARD_COLUMNS = { 0 => "Backlog", 1 => "Next", 2 => "Doing", 3 => "Done" }.freeze
  RECURRENCES = %w[daily weekdays weekly monthly].freeze

  belongs_to :project, optional: true
  belongs_to :parent, class_name: "Task", optional: true
  belongs_to :page, optional: true
  has_many :subtasks, -> { order(:position, :created_at) }, class_name: "Task", foreign_key: :parent_id, dependent: :destroy
  has_many :calendar_events, dependent: :destroy
  has_many :focus_sessions, dependent: :nullify
  # Links are removed by Integrations::PushJob after the delete has been pushed.
  has_many :sync_links, as: :record

  validates :title, presence: true, length: { maximum: 300 }
  validate -> { errors.add(:record_refs, "must be at most #{RecordRefs::LIMIT} \"<extension>/<record id>\" links") unless RecordRefs.valid?(record_refs) }
  validates :status, inclusion: { in: STATUSES }
  validates :priority, inclusion: { in: 0..3 }
  validates :duration_minutes, numericality: { in: 1..1440 }, allow_nil: true
  validates :recurrence, inclusion: { in: RECURRENCES }, allow_nil: true
  validates :board_column, inclusion: { in: BOARD_COLUMNS.keys }

  scope :open, -> { where.not(status: "done") }
  scope :inbox, -> { where(status: "inbox") }
  scope :planned, -> { where(status: "planned") }
  scope :done, -> { where(status: "done") }
  scope :roots, -> { where(parent_id: nil) }
  scope :ordered, -> { order(:position, :created_at) }
  scope :overdue, ->(today) { open.where("due_on < ?", today) }
  scope :scheduled_on, ->(date) {
    tz = Time.zone
    where(scheduled_at: tz.local(date.year, date.month, date.day)..tz.local(date.year, date.month, date.day).end_of_day)
  }
  scope :unscheduled, -> { where(scheduled_at: nil) }
  scope :search, ->(query) {
    q = "%#{sanitize_sql_like(query.to_s.strip)}%"
    where("title ILIKE :q OR notes ILIKE :q", q: q)
  }

  before_validation :set_defaults
  before_save :sync_status_with_schedule
  before_save :keep_focus_resize, if: :duration_minutes_changed?

  # Changes the block's length from a focus session. The length it had
  # before is kept for the next occurrence of a recurring task, so only an
  # edit outside focus carries forward. 0 stands for "no length of its own".
  def resize_for_focus!(minutes)
    self.duration_before_focus ||= duration_minutes || 0
    @resizing_for_focus = true
    update!(duration_minutes: minutes)
  ensure
    @resizing_for_focus = false
  end

  def done?
    status == "done"
  end

  def paused?
    paused_at.present?
  end

  def effective_duration
    duration_minutes || account.default_task_minutes
  end

  def complete!
    transaction do
      update!(status: "done", completed_at: Time.current, paused_at: nil, board_column: 3)
      spawn_next_occurrence if recurrence.present?
    end
  end

  def reopen!
    update!(status: scheduled_at ? "planned" : "inbox", completed_at: nil, board_column: [ board_column, 2 ].min)
  end

  def pause!
    update!(paused_at: Time.current)
  end

  def resume!
    update!(paused_at: nil)
  end

  def schedule!(at, minutes: nil)
    update!(scheduled_at: at, duration_minutes: minutes || effective_duration, status: "planned")
  end

  def unschedule!
    update!(scheduled_at: nil, status: "inbox")
  end

  def scheduled_end
    scheduled_at && scheduled_at + effective_duration.minutes
  end

  def subtask_progress
    total = subtasks.size
    total.zero? ? nil : [ subtasks.count(&:done?), total ]
  end

  def next_occurrence_date(from)
    case recurrence
    when "daily" then from + 1
    when "weekdays"
      date = from + 1
      date += 1 while date.saturday? || date.sunday?
      date
    when "weekly" then from + 7
    when "monthly" then from >> 1
    end
  end

  private

  def set_defaults
    self.priority ||= 0
    self.board_column = 3 if status == "done"
  end

  def sync_status_with_schedule
    return if done?
    self.status = scheduled_at.present? ? "planned" : "inbox"
  end

  def keep_focus_resize
    self.duration_before_focus = nil unless @resizing_for_focus
  end

  def planned_duration
    duration_before_focus ? duration_before_focus.nonzero? : duration_minutes
  end

  def spawn_next_occurrence
    base = (due_on || scheduled_at&.to_date || Time.zone.today)
    next_date = next_occurrence_date(base)
    account.tasks.create!(
      title: title, notes: notes, project: project, priority: priority, duration_minutes: planned_duration,
      recurrence: recurrence, due_on: next_date, tag_names: tag_names,
      scheduled_at: scheduled_at && scheduled_at.change(year: next_date.year, month: next_date.month, day: next_date.day)
    )
  end
end
