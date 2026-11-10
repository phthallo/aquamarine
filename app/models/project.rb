class Project < ApplicationRecord
  include AccountScoped
  include Tracked
  include Synced

  COLORS = Tag::COLORS

  belongs_to :page, optional: true
  has_many :tasks, dependent: :nullify

  validates :name, presence: true, length: { maximum: 80 }
  validates :color, inclusion: { in: COLORS }
  validates :keyword, length: { maximum: 40 }

  normalizes :keyword, with: -> { _1.strip.downcase.presence }

  scope :active, -> { where(archived_at: nil) }
  scope :ordered, -> { order(:position, :created_at) }

  def archived?
    archived_at.present?
  end

  def open_tasks
    tasks.open
  end

  # Matches "#keyword" or the project name inside captured text.
  def matches?(text)
    down = text.downcase
    (keyword.present? && down.include?("##{keyword}")) || down.include?("##{name.downcase.tr(' ', '-')}")
  end
end
