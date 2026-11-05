class CreatePublications < ActiveRecord::Migration[8.1]
  def change
    create_table :publications, id: :uuid do |t|
      t.references :account, type: :uuid, null: false, foreign_key: true
      t.references :page, type: :uuid, foreign_key: { on_delete: :nullify }, index: { unique: true }
      t.string :slug, null: false
      t.references :author_user, type: :uuid, foreign_key: { to_table: :users, on_delete: :nullify }
      t.string :author_name, null: false
      t.string :title, null: false, default: ""
      t.text :body, null: false, default: ""
      t.jsonb :link_targets, null: false, default: {}
      t.uuid :linked_page_ids, array: true, null: false, default: []
      t.jsonb :look, null: false, default: {}
      t.jsonb :display, null: false, default: {}
      t.datetime :edited_at, null: false
      t.datetime :published_at, null: false
      t.string :password_digest
      t.integer :password_version, null: false, default: 0
      t.datetime :expires_at
      t.datetime :taken_down_at
      t.string :takedown_reason
      t.timestamps
    end
    add_index :publications, :linked_page_ids, using: :gin

    # Every slug a publication has held. Outlives the workspace so a removed
    # page's URL is not handed to someone else straight away.
    create_table :published_slugs, id: :uuid do |t|
      t.string :host, null: false, default: ""
      t.string :slug, null: false
      t.references :publication, type: :uuid, foreign_key: { on_delete: :nullify }
      t.datetime :released_at
      t.timestamps
    end
    add_index :published_slugs, %i[host slug], unique: true
  end
end
