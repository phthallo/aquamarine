class AddScopesToSessions < ActiveRecord::Migration[8.1]
  def change
    # NULL keeps every token made before scopes existed at full access.
    add_column :sessions, :scopes, :string, array: true
    add_column :sessions, :extension_id, :string
  end
end
