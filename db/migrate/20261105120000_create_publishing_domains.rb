class CreatePublishingDomains < ActiveRecord::Migration[8.1]
  def change
    create_table :publishing_domains, id: :uuid do |t|
      t.references :account, type: :uuid, null: false, foreign_key: true
      t.string :host, null: false
      t.string :token, null: false
      t.string :status, null: false, default: "pending"
      t.string :failure
      t.datetime :checked_at
      t.datetime :verified_at
      t.timestamps
    end
    # Anyone can add a host while it is pending; only its DNS owner verifies it.
    add_index :publishing_domains, :host, unique: true, where: "status = 'verified'"
    add_index :publishing_domains, %i[account_id host], unique: true

    add_reference :publications, :domain, type: :uuid, foreign_key: { to_table: :publishing_domains, on_delete: :nullify }
  end
end
