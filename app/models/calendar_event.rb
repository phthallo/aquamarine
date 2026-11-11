class CalendarEvent < ApplicationRecord
  include AccountScoped
  include Tracked
  include Taggable
  include Synced
  include Sealed

  seals :calendar_events, :title, :location, :meeting_url

  SOURCES = %w[aquamarine google].freeze
  RECURRENCES = %w[yearly].freeze

  belongs_to :task, optional: true
  has_many :sync_links, as: :record

  validates :title, presence: true, length: { maximum: 300 }, unless: :sealed?
  validates :source, inclusion: { in: SOURCES }
  validates :recurrence, inclusion: { in: RECURRENCES }, allow_nil: true
  validates :extension_id, format: { with: /\A[a-z0-9][a-z0-9-]{1,63}\z/ }, allow_nil: true
  validates :record_id, format: { with: /\A[\w-]{1,64}\z/ }, allow_nil: true
  validate :ends_after_start

  scope :between, ->(from, to) { where("starts_at < ? AND ends_at > ?", to, from).order(:starts_at) }
  scope :external, -> { where.not(source: "aquamarine") }

  # Events overlapping from...to, a yearly one once for each year it falls
  # in. Each occurrence is a read-only copy with the event's id and the
  # times of that year.
  def self.occurring(from, to)
    once = where(recurrence: nil).between(from, to).to_a
    yearly = where.not(recurrence: nil).where("starts_at < ?", to).to_a.flat_map { _1.occurrences(from, to) }
    (once + yearly).sort_by(&:starts_at)
  end

  def occurrences(from, to)
    (from.year - 1..to.year).filter_map do |year|
      shift = year - starts_at.year
      next if shift.negative?
      start = starts_at.advance(years: shift)
      finish = ends_at.advance(years: shift)
      next unless start < to && finish > from
      next self if shift.zero?
      copy = self.class.instantiate(attributes.merge("starts_at" => start, "ends_at" => finish))
      %i[tags task].each { |name| copy.association(name).target = association(name).target if association(name).loaded? }
      copy.readonly!
      copy
    end
  end

  def duration_minutes
    ((ends_at - starts_at) / 60).round
  end

  def external?
    source != "aquamarine"
  end

  # Events from Google stay plain: Google holds their text anyway, and its
  # sync writes them without a key.
  def sealable?
    !external?
  end

  private

  def ends_after_start
    errors.add(:ends_at, "must be after the start") if starts_at && ends_at && ends_at <= starts_at
  end
end
