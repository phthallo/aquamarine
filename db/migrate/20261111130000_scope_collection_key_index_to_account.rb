# 20261110120000 was changed to put account_id in this index after some
# databases had already run it without.
class ScopeCollectionKeyIndexToAccount < ActiveRecord::Migration[8.1]
  def up
    remove_index :collection_keys, name: "index_collection_keys_uniqueness", if_exists: true
    add_index :collection_keys, [ :session_id, :account_id, :extension_id, :collection, :key_version ], unique: true, name: "index_collection_keys_uniqueness"
  end

  def down
  end
end
