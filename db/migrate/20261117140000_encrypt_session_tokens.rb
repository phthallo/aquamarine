class EncryptSessionTokens < ActiveRecord::Migration[8.1]
  # Encrypts the tokens already stored, so signed-in devices keep working and
  # keep their collection keys.
  def up
    type = Session.type_for_attribute(:token)
    select_rows("SELECT id, token FROM sessions").each do |id, token|
      connection.execute "UPDATE sessions SET token = #{connection.quote(type.serialize(token))} WHERE id = #{connection.quote(id)}"
    end
  end

  def down
    raise ActiveRecord::IrreversibleMigration
  end
end
