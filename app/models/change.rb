class Change < ApplicationRecord
  belongs_to :account

  SYNCED_TYPES = %w[Page Project Task CalendarEvent FocusSession Routine RoutineStep RoutineRun Tag Notification].freeze

  scope :since, ->(cursor) { where("id > ?", cursor.to_i).order(:id) }

  def record
    return nil if action == "deleted"
    record_type.constantize.find_by(id: record_id)
  end
end
