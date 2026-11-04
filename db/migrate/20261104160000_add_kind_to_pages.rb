class AddKindToPages < ActiveRecord::Migration[8.1]
  def up
    add_column :pages, :kind, :string, default: "page", null: false
    # Vault imports and the daily notes page made empty parent pages to stand
    # in for folders.
    execute <<~SQL
      UPDATE pages SET kind = 'folder'
      WHERE body = '' AND template = false
        AND EXISTS (SELECT 1 FROM pages children WHERE children.parent_id = pages.id)
    SQL
  end

  def down
    remove_column :pages, :kind
  end
end
