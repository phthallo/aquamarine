class AddTokenCertificatesToSessions < ActiveRecord::Migration[8.1]
  def change
    add_column :sessions, :token_certificate, :text
    add_reference :sessions, :token_signer, type: :uuid, foreign_key: { to_table: :identity_keys, on_delete: :nullify }, index: false
  end
end
