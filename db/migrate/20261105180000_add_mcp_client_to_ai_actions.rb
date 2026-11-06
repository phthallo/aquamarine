class AddMcpClientToAiActions < ActiveRecord::Migration[8.1]
  def change
    change_column_null :ai_actions, :ai_run_id, true
    add_reference :ai_actions, :session, type: :uuid, foreign_key: { on_delete: :nullify }
    add_column :ai_actions, :client, :string
    add_index :ai_actions, %i[account_id created_at], where: "client IS NOT NULL", name: "index_ai_actions_from_mcp_clients"
  end
end
