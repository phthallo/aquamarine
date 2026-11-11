class AddRecordRefsToPages < ActiveRecord::Migration[8.1]
  def change
    add_column :pages, :record_refs, :string, array: true, default: [], null: false
    add_index :pages, :record_refs, using: :gin
  end
end
