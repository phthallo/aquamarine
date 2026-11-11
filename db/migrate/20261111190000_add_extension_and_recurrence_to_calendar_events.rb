class AddExtensionAndRecurrenceToCalendarEvents < ActiveRecord::Migration[8.1]
  def change
    add_column :calendar_events, :extension_id, :string
    add_column :calendar_events, :record_id, :string
    add_column :calendar_events, :recurrence, :string
    add_index :calendar_events, %i[account_id extension_id record_id]
    add_index :calendar_events, %i[account_id recurrence], where: "recurrence IS NOT NULL"
  end
end
