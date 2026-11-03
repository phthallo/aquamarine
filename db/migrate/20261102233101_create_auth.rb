class CreateAuth < ActiveRecord::Migration[8.1]
  def change
    enable_extension "pgcrypto"

    create_table :identities, id: :uuid do |t|
      t.string :email_address, null: false
      t.timestamps
    end
    add_index :identities, :email_address, unique: true

    create_table :passkeys, id: :uuid do |t|
      t.references :identity, null: false, type: :uuid, foreign_key: true
      t.string :external_id, null: false
      t.text :public_key, null: false
      t.bigint :sign_count, null: false, default: 0
      t.string :name
      t.timestamps
    end
    add_index :passkeys, :external_id, unique: true

    create_table :sessions, id: :uuid do |t|
      t.references :identity, null: false, type: :uuid, foreign_key: true
      t.string :token, null: false
      t.string :kind, null: false, default: "browser"
      t.string :name
      t.string :user_agent
      t.string :ip_address
      t.datetime :last_used_at
      t.timestamps
    end
    add_index :sessions, :token, unique: true

    create_table :magic_links, id: :uuid do |t|
      t.references :identity, null: false, type: :uuid, foreign_key: true
      t.string :code, null: false
      t.string :purpose, null: false, default: "sign_in"
      t.datetime :expires_at, null: false
      t.datetime :used_at
      t.timestamps
    end
    add_index :magic_links, :code, unique: true
  end
end
