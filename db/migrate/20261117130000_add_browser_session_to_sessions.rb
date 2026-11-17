class AddBrowserSessionToSessions < ActiveRecord::Migration[8.1]
  def change
    add_reference :sessions, :browser_session, type: :uuid, foreign_key: { to_table: :sessions, on_delete: :cascade }
  end
end
