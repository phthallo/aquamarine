class CreatePendingSignIns < ActiveRecord::Migration[8.1]
  def change
    create_table :pending_sign_ins, id: :uuid do |t|
      t.string :code, null: false
      t.string :device_name
      t.references :session, type: :uuid, foreign_key: { on_delete: :nullify }
      t.string :error
      t.datetime :expires_at, null: false
      t.timestamps
    end
    add_index :pending_sign_ins, :code, unique: true
  end
end
