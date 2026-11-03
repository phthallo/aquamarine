class CreateRoutines < ActiveRecord::Migration[8.1]
  def change
    create_table :routines, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.string :name, null: false
      t.string :icon
      t.string :color, null: false, default: "blue"
      t.time :finish_by
      t.string :days, array: true, null: false, default: []
      t.integer :position, null: false, default: 0
      t.boolean :halfway_cue, null: false, default: true
      t.boolean :sound, null: false, default: true
      t.datetime :archived_at
      t.timestamps
    end
    add_index :routines, [ :account_id, :position ]

    create_table :routine_steps, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :routine, null: false, type: :uuid
      t.string :name, null: false
      t.string :icon
      t.integer :estimated_seconds, null: false, default: 300
      t.boolean :optional, null: false, default: false
      t.integer :position, null: false, default: 0
      t.timestamps
    end
    add_index :routine_steps, [ :routine_id, :position ]

    create_table :routine_runs, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :routine, null: false, type: :uuid
      t.datetime :started_at, null: false
      t.datetime :finished_at
      t.datetime :target_finish_at
      t.string :status, null: false, default: "running"
      t.timestamps
    end
    add_index :routine_runs, [ :routine_id, :started_at ]

    create_table :routine_step_runs, id: :uuid do |t|
      t.references :account, null: false, type: :uuid, index: false
      t.references :routine_run, null: false, type: :uuid
      t.references :routine_step, null: false, type: :uuid
      t.integer :position, null: false, default: 0
      t.integer :predicted_seconds, null: false, default: 0
      t.datetime :started_at
      t.datetime :ended_at
      t.integer :paused_seconds, null: false, default: 0
      t.string :outcome
      t.timestamps
    end
    add_index :routine_step_runs, [ :routine_step_id, :ended_at ]
  end
end
