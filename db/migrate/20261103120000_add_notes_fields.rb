class AddNotesFields < ActiveRecord::Migration[8.1]
  def change
    add_column :pages, :aliases, :string, array: true, default: [], null: false
    add_column :accounts, :ai_api_key, :string
  end
end
