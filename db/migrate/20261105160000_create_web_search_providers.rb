class CreateWebSearchProviders < ActiveRecord::Migration[8.1]
  def change
    create_table :web_search_providers, id: :uuid do |t|
      t.references :user, type: :uuid, null: false, foreign_key: true, index: { unique: true }
      t.string :kind, null: false
      t.string :base_url
      t.text :api_key
      t.timestamps
    end
  end
end
