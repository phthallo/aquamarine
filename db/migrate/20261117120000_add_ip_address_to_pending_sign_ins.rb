class AddIpAddressToPendingSignIns < ActiveRecord::Migration[8.1]
  def change
    add_column :pending_sign_ins, :ip_address, :string
  end
end
