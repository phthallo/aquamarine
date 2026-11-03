class Notification < ApplicationRecord
  include AccountScoped
  include Tracked

  KINDS = %w[routine_due task_due sync_error daily_report weekly_report].freeze

  validates :kind, inclusion: { in: KINDS }
  validates :title, presence: true, length: { maximum: 200 }

  scope :unread, -> { where(read_at: nil) }
  scope :recent, -> { order(created_at: :desc).limit(50) }

  def read?
    read_at.present?
  end
end
