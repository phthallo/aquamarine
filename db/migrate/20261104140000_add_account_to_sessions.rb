class AddAccountToSessions < ActiveRecord::Migration[8.1]
  def change
    # NULL keeps every token made before this reaching all of its user's workspaces.
    add_reference :sessions, :account, type: :uuid, index: true, foreign_key: { on_delete: :cascade }
  end
end
