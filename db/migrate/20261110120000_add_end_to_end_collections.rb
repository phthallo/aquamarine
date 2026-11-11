class AddEndToEndCollections < ActiveRecord::Migration[8.1]
  def change
    # Collection name => the key version its records are encrypted with.
    add_column :extension_installs, :encrypted_collections, :jsonb, default: {}, null: false

    change_column_null :extension_records, :data, true
    add_column :extension_records, :ciphertext, :text
    add_column :extension_records, :key_version, :integer

    add_column :sessions, :secret_digest, :string
    add_column :sessions, :expires_at, :datetime
    add_column :sessions, :last_used_ip, :string
    add_column :sessions, :public_key, :text
    add_column :sessions, :encrypted_private_key, :text

    create_table :collection_keys, id: :uuid do |t|
      t.references :session, type: :uuid, null: false, foreign_key: { on_delete: :cascade }, index: false
      t.references :account, type: :uuid, null: false, foreign_key: { on_delete: :cascade }
      t.string :extension_id, null: false
      t.string :collection, null: false
      t.integer :key_version, null: false
      t.text :ephemeral_public_key, null: false
      t.text :wrapped_key, null: false
      t.timestamps
    end
    add_index :collection_keys, [ :session_id, :account_id, :extension_id, :collection, :key_version ], unique: true, name: "index_collection_keys_uniqueness"
  end
end
