class AddCiphertextToPagesAndCalendarEvents < ActiveRecord::Migration[8.1]
  def change
    add_column :pages, :ciphertext, :text
    add_column :pages, :key_version, :integer
    add_column :calendar_events, :ciphertext, :text
    add_column :calendar_events, :key_version, :integer
  end
end
