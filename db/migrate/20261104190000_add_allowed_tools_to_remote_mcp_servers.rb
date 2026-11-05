class AddAllowedToolsToRemoteMcpServers < ActiveRecord::Migration[8.1]
  def change
    add_column :remote_mcp_servers, :allowed_tools, :jsonb, default: [], null: false
  end
end
