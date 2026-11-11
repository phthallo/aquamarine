class AddCollectionsToRekeyToAccounts < ActiveRecord::Migration[8.1]
  def change
    add_column :accounts, :collections_to_rekey, :jsonb, default: [], null: false
  end
end
