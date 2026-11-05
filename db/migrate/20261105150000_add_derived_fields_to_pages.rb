class AddDerivedFieldsToPages < ActiveRecord::Migration[8.1]
  def up
    add_column :pages, :link_titles, :string, array: true, default: [], null: false
    add_column :pages, :category, :string
    add_column :pages, :note_date, :string

    Page.reset_column_information
    Page.where(kind: "page").find_each do |page|
      props = page.properties
      page.update_columns(link_titles: page.wikilink_titles, category: props["category"].to_s.presence, note_date: props["date"].to_s.presence)
    end
  end

  def down
    remove_column :pages, :link_titles
    remove_column :pages, :category
    remove_column :pages, :note_date
  end
end
