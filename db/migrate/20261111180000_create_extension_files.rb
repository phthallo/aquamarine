class CreateExtensionFiles < ActiveRecord::Migration[8.1]
  def change
    create_table :extension_files, id: :uuid do |t|
      t.references :account, type: :uuid, null: false, foreign_key: true, index: false
      t.string :extension_id, null: false
      t.text :ciphertext, null: false
      t.integer :byte_size, null: false
      t.timestamps
    end
    add_index :extension_files, %i[account_id extension_id]
  end
end
