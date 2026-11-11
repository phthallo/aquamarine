class AddIdentityKeys < ActiveRecord::Migration[8.1]
  def change
    create_table :identity_keys, id: :uuid do |t|
      t.references :identity, type: :uuid, null: false, foreign_key: { on_delete: :cascade }, index: false
      t.integer :version, null: false
      t.text :encryption_public_key, null: false
      t.text :signing_public_key, null: false
      t.text :self_signature, null: false
      t.text :recovery_public_key, null: false
      # HMAC under a key derived from the recovery code, so the server cannot
      # hand a recovering device a key of its own making. Null on versions
      # made by rotation, which carry the previous version's signature.
      t.text :recovery_check
      t.text :rotation_signature
      t.datetime :retired_at
      t.timestamps
    end
    add_index :identity_keys, [ :identity_id, :version ], unique: true
    add_index :identity_keys, :identity_id, unique: true, where: "retired_at IS NULL", name: "index_identity_keys_current"

    # A key's private halves wrapped to a device session, or to the recovery
    # key when session_id is null.
    create_table :identity_key_grants, id: :uuid do |t|
      t.references :identity_key, type: :uuid, null: false, foreign_key: { on_delete: :cascade }, index: false
      t.references :session, type: :uuid, foreign_key: { on_delete: :cascade }
      t.text :ephemeral_public_key, null: false
      t.text :wrapped_key, null: false
      t.text :wrapped_signing_key
      t.text :certificate
      t.timestamps
    end
    add_index :identity_key_grants, [ :identity_key_id, :session_id ], unique: true, nulls_not_distinct: true

    create_table :identity_key_signatures, id: :uuid do |t|
      t.references :signer, type: :uuid, null: false, foreign_key: { to_table: :identity_keys, on_delete: :cascade }, index: false
      t.references :subject, type: :uuid, null: false, foreign_key: { to_table: :identity_keys, on_delete: :cascade }
      t.text :signature, null: false
      t.timestamps
    end
    add_index :identity_key_signatures, [ :signer_id, :subject_id ], unique: true

    change_column_null :collection_keys, :session_id, true
    add_reference :collection_keys, :identity_key, type: :uuid, foreign_key: { on_delete: :cascade }, index: false
    add_index :collection_keys, [ :identity_key_id, :account_id, :extension_id, :collection, :key_version ], unique: true, name: "index_collection_keys_identity_uniqueness"
    # The identity key that wrapped and signed a key for an identity key
    # holder, so a device can tell a member's grant from one the server made.
    add_reference :collection_keys, :signer, type: :uuid, foreign_key: { to_table: :identity_keys, on_delete: :nullify }
    add_column :collection_keys, :signature, :text
    add_check_constraint :collection_keys, "(session_id IS NULL) <> (identity_key_id IS NULL)", name: "collection_keys_one_holder"
  end
end
