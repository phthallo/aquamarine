class AddConversationToAiRuns < ActiveRecord::Migration[8.1]
  def up
    add_column :ai_runs, :conversation_id, :uuid
    add_column :ai_runs, :question, :jsonb
    execute "UPDATE ai_runs SET conversation_id = id"
    change_column_null :ai_runs, :conversation_id, false
    add_index :ai_runs, %i[conversation_id created_at]
    add_foreign_key :ai_runs, :ai_runs, column: :conversation_id, on_delete: :cascade
  end

  def down
    remove_foreign_key :ai_runs, column: :conversation_id
    remove_column :ai_runs, :conversation_id
    remove_column :ai_runs, :question
  end
end
