class AddLocationAndCategoryToTasks < ActiveRecord::Migration[8.1]
  def change
    add_column :tasks, :location, :string
    add_column :tasks, :category, :string
  end
end
