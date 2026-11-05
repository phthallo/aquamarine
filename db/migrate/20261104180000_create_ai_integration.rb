class CreateAiIntegration < ActiveRecord::Migration[8.1]
  def change
    add_column :users, :ai_enabled, :boolean, default: false, null: false

    create_table :ai_providers, id: :uuid do |t|
      t.references :user, type: :uuid, null: false, foreign_key: true
      t.string :name, null: false
      t.string :kind, null: false
      t.string :base_url
      t.string :model, null: false
      t.text :api_key
      t.boolean :selected, default: false, null: false
      t.timestamps
    end

    create_table :remote_mcp_servers, id: :uuid do |t|
      t.references :user, type: :uuid, null: false, foreign_key: true
      t.string :name, null: false
      t.string :url, null: false
      t.boolean :enabled, default: true, null: false
      t.string :auth_kind, default: "none", null: false
      t.string :header_name
      t.text :header_value
      t.string :oauth_client_id
      t.text :oauth_client_secret
      t.text :oauth_client_information
      t.text :oauth_tokens
      t.text :oauth_pending
      t.jsonb :tools, default: [], null: false
      t.datetime :tools_refreshed_at
      t.string :last_error
      t.timestamps
    end

    create_table :ai_runs, id: :uuid do |t|
      t.references :user, type: :uuid, null: false, foreign_key: true
      t.references :account, type: :uuid, null: false, foreign_key: true
      t.references :ai_provider, type: :uuid, foreign_key: { on_delete: :nullify }
      t.text :prompt, null: false
      t.jsonb :context, default: {}, null: false
      t.jsonb :transcript, default: [], null: false
      t.text :reply
      t.string :status, default: "running", null: false
      t.string :error
      t.timestamps
    end

    create_table :ai_actions, id: :uuid do |t|
      t.references :ai_run, type: :uuid, null: false, foreign_key: { on_delete: :cascade }
      t.references :user, type: :uuid, null: false, foreign_key: true
      t.references :account, type: :uuid, null: false, foreign_key: true
      t.references :remote_mcp_server, type: :uuid, foreign_key: { on_delete: :nullify }
      t.string :tool, null: false
      t.jsonb :arguments, default: {}, null: false
      t.string :summary, null: false
      t.string :status, default: "proposed", null: false
      t.jsonb :result
      t.jsonb :undo
      t.string :error
      t.datetime :applied_at
      t.timestamps
    end
  end
end
