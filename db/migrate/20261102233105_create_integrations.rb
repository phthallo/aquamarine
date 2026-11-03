class CreateIntegrations < ActiveRecord::Migration[8.1]
  def change
    create_table :connections, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :provider, null: false
      t.string :status, null: false, default: "connected"
      t.text :access_token
      t.text :refresh_token
      t.datetime :expires_at
      t.string :scopes
      t.string :external_account_id
      t.string :external_account_name
      t.jsonb :settings, null: false, default: {}
      t.string :sync_cursor
      t.datetime :last_synced_at
      t.string :last_error
      t.timestamps
    end
    add_index :connections, [ :account_id, :provider ], unique: true

    create_table :sync_links, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :connection, null: false, type: :uuid
      t.references :record, null: false, type: :uuid, polymorphic: true
      t.string :external_id, null: false
      t.string :external_version
      t.datetime :pushed_at
      t.datetime :pulled_at
      t.timestamps
    end
    add_index :sync_links, [ :connection_id, :external_id ], unique: true
    add_index :sync_links, [ :record_type, :record_id, :connection_id ], unique: true

    create_table :inbound_events, id: :uuid do |t|
      t.string :provider, null: false
      t.string :external_id
      t.jsonb :payload, null: false, default: {}
      t.datetime :processed_at
      t.string :error
      t.timestamps
    end
    add_index :inbound_events, [ :provider, :external_id ], unique: true, where: "external_id IS NOT NULL"

    create_table :webhooks, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :url, null: false
      t.string :secret, null: false
      t.string :events, array: true, null: false, default: []
      t.boolean :enabled, null: false, default: true
      t.datetime :last_delivered_at
      t.integer :last_status
      t.timestamps
    end
    add_index :webhooks, :account_id

    create_table :changes do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :record_type, null: false
      t.uuid :record_id, null: false
      t.string :action, null: false
      t.datetime :created_at, null: false
    end
    add_index :changes, [ :account_id, :id ]

    create_table :notifications, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :kind, null: false
      t.string :title, null: false
      t.string :body
      t.string :path
      t.datetime :read_at
      t.timestamps
    end
    add_index :notifications, [ :account_id, :created_at ]
  end
end
