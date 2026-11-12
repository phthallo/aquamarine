class AddRecordRefsToTasksAndCalendarEvents < ActiveRecord::Migration[8.1]
  def change
    add_column :tasks, :record_refs, :string, array: true, default: [], null: false
    # Text, not an array: it is sealed with the event's other text fields.
    add_column :calendar_events, :record_refs, :text, default: "", null: false
  end
end
