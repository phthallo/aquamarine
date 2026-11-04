class CalendarEvent < ApplicationRecord
  include AccountScoped
  include Tracked
  include Taggable
  include Synced

  SOURCES = %w[aquamarine google].freeze

  belongs_to :task, optional: true
  has_many :sync_links, as: :record

  validates :title, presence: true, length: { maximum: 300 }
  validates :source, inclusion: { in: SOURCES }
  validate :ends_after_start

  scope :between, ->(from, to) { where("starts_at < ? AND ends_at > ?", to, from).order(:starts_at) }
  scope :external, -> { where.not(source: "aquamarine") }

  def duration_minutes
    ((ends_at - starts_at) / 60).round
  end

  def external?
    source != "aquamarine"
  end

  private

  def ends_after_start
    errors.add(:ends_at, "must be after the start") if starts_at && ends_at && ends_at <= starts_at
  end
end
