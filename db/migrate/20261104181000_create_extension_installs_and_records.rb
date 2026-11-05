class CreateExtensionInstallsAndRecords < ActiveRecord::Migration[8.1]
  def change
    create_table :extension_installs, id: :uuid do |t|
      t.references :account, type: :uuid, null: false, foreign_key: true
      t.string :extension_id, null: false
      t.string :name, null: false
      t.string :version, null: false
      t.jsonb :declaration, default: {}, null: false
      t.timestamps
    end
    add_index :extension_installs, %i[account_id extension_id], unique: true

    create_table :extension_records, id: :uuid do |t|
      t.references :account, type: :uuid, null: false, foreign_key: true, index: false
      t.string :extension_id, null: false
      t.string :collection, null: false
      # Encrypted JSON, so it cannot be queried in SQL.
      t.text :data, null: false
      t.timestamps
    end
    add_index :extension_records, %i[account_id extension_id collection updated_at], name: "index_extension_records_on_collection"
  end
end
