class AddGithubToIdentities < ActiveRecord::Migration[8.1]
  def change
    add_column :identities, :github_id, :string
    add_column :identities, :github_login, :string
    add_index :identities, :github_id, unique: true
  end
end
