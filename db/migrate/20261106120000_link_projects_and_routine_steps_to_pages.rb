class LinkProjectsAndRoutineStepsToPages < ActiveRecord::Migration[8.1]
  def up
    add_reference :projects, :page, type: :uuid, foreign_key: { on_delete: :nullify }
    add_reference :routine_steps, :page, type: :uuid, foreign_key: { on_delete: :nullify }

    # The Inbox start page became the Tasks screen's inbox.
    execute <<~SQL
      UPDATE accounts SET preferences = jsonb_set(preferences, '{start_page}', '"tasks"')
      WHERE preferences->>'start_page' = 'inbox'
    SQL
  end

  def down
    execute <<~SQL
      UPDATE accounts SET preferences = jsonb_set(preferences, '{start_page}', '"inbox"')
      WHERE preferences->>'start_page' = 'tasks'
    SQL
    remove_reference :routine_steps, :page
    remove_reference :projects, :page
  end
end
