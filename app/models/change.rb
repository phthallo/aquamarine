class Change < ApplicationRecord
  belongs_to :account

  SYNCED_TYPES = %w[Account Page Project Task CalendarEvent FocusSession Routine RoutineStep RoutineRun Tag Notification].freeze

  scope :since, ->(cursor) { where("id > ?", cursor.to_i).order(:id) }

  # An Account change carries no record; clients read it from /me.
  def record
    return nil if action == "deleted" || record_type == "Account"
    record_type.constantize.find_by(id: record_id)
  end
end
