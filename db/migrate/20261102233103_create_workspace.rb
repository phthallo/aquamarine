class CreateWorkspace < ActiveRecord::Migration[8.1]
  def change
    create_table :pages, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :parent, type: :uuid
      t.string :title, null: false, default: ""
      t.text :body, null: false, default: ""
      t.string :icon
      t.boolean :template, null: false, default: false
      t.boolean :favorite, null: false, default: false
      t.integer :position, null: false, default: 0
      t.datetime :archived_at
      t.timestamps
    end
    add_index :pages, [ :account_id, :parent_id, :position ]
    add_index :pages, [ :account_id, :updated_at ]

    create_table :page_links, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :source_page, null: false, type: :uuid
      t.references :target_page, null: false, type: :uuid
      t.timestamps
    end
    add_index :page_links, [ :source_page_id, :target_page_id ], unique: true

    create_table :tags, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :name, null: false
      t.string :color, null: false, default: "gray"
      t.timestamps
    end
    add_index :tags, [ :account_id, :name ], unique: true

    create_table :taggings, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :tag, null: false, type: :uuid
      t.references :taggable, null: false, type: :uuid, polymorphic: true
      t.timestamps
    end
    add_index :taggings, [ :tag_id, :taggable_type, :taggable_id ], unique: true

    create_table :projects, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :name, null: false
      t.string :color, null: false, default: "blue"
      t.string :keyword
      t.integer :position, null: false, default: 0
      t.datetime :archived_at
      t.timestamps
    end
    add_index :projects, [ :account_id, :position ]

    create_table :tasks, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :project, type: :uuid
      t.references :parent, type: :uuid
      t.references :page, type: :uuid
      t.string :title, null: false
      t.text :notes, null: false, default: ""
      t.string :status, null: false, default: "inbox"
      t.integer :priority, null: false, default: 0
      t.integer :duration_minutes
      t.date :due_on
      t.datetime :scheduled_at
      t.string :recurrence
      t.integer :position, null: false, default: 0
      t.integer :board_column, null: false, default: 0
      t.datetime :completed_at
      t.datetime :paused_at
      t.timestamps
    end
    add_index :tasks, [ :account_id, :status, :position ]
    add_index :tasks, [ :account_id, :scheduled_at ]
    add_index :tasks, [ :account_id, :due_on ]

    create_table :calendar_events, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :task, type: :uuid
      t.string :title, null: false
      t.datetime :starts_at, null: false
      t.datetime :ends_at, null: false
      t.boolean :all_day, null: false, default: false
      t.string :location
      t.string :meeting_url
      t.string :source, null: false, default: "aquamarine"
      t.timestamps
    end
    add_index :calendar_events, [ :account_id, :starts_at ]

    create_table :focus_sessions, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :task, type: :uuid
      t.datetime :started_at, null: false
      t.datetime :ended_at
      t.integer :planned_minutes, null: false, default: 25
      t.string :outcome
      t.timestamps
    end
    add_index :focus_sessions, [ :account_id, :started_at ]

    create_table :captures, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.text :text, null: false
      t.string :source, null: false, default: "web"
      t.integer :task_count, null: false, default: 0
      t.timestamps
    end
  end
end
