class AddAutoExtendToFocusSessions < ActiveRecord::Migration[8.1]
  def change
    add_column :focus_sessions, :auto_extend, :boolean, default: false, null: false
    add_column :tasks, :duration_before_focus, :integer
  end
end
