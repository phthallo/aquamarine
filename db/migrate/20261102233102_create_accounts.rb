class CreateAccounts < ActiveRecord::Migration[8.1]
  def change
    create_table :accounts, id: :uuid do |t|
      t.string :name, null: false
      t.jsonb :preferences, null: false, default: {}
      t.datetime :onboarded_at
      t.timestamps
    end

    create_table :users, id: :uuid do |t|
      t.references :identity, null: false, type: :uuid, foreign_key: true, index: { unique: true }
      t.string :name, null: false
      t.string :timezone, null: false, default: "UTC"
      t.timestamps
    end

    create_table :memberships, id: :uuid do |t|
      t.references :user, null: false, type: :uuid, foreign_key: true
      t.references :account, null: false, type: :uuid, foreign_key: true
      t.integer :role, null: false, default: 0
      t.timestamps
    end
    add_index :memberships, [ :user_id, :account_id ], unique: true

    create_table :invitations, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, foreign_key: true
      t.string :email_address, null: false
      t.string :token, null: false
      t.datetime :accepted_at
      t.timestamps
    end
    add_index :invitations, :token, unique: true
  end
end
