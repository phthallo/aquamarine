class CalendarEvent < ApplicationRecord
  include AccountScoped
  include Tracked
  include Synced

  SOURCES = %w[aquatic google].freeze

  belongs_to :task, optional: true
  has_many :sync_links, as: :record

  validates :title, presence: true, length: { maximum: 300 }
  validates :source, inclusion: { in: SOURCES }
  validate :ends_after_start

  scope :between, ->(from, to) { where("starts_at < ? AND ends_at > ?", to, from).order(:starts_at) }
  scope :external, -> { where.not(source: "aquatic") }

  def duration_minutes
    ((ends_at - starts_at) / 60).round
  end

  def external?
    source != "aquatic"
  end

  private

  def ends_after_start
    errors.add(:ends_at, "must be after the start") if starts_at && ends_at && ends_at <= starts_at
  end
end
