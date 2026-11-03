class AddSecondaryTokenToConnections < ActiveRecord::Migration[8.1]
  def change
    # Slack installs return a bot token and a user token; both are needed.
    add_column :connections, :secondary_token, :text
  end
end
