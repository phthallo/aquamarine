-- The repeating task whose completion made this occurrence, so reopening
-- that task can take back an occurrence nobody has touched.
ALTER TABLE tasks ADD COLUMN spawned_from_id uuid REFERENCES tasks (id) ON DELETE SET NULL;
CREATE INDEX index_tasks_on_spawned_from_id ON tasks (spawned_from_id) WHERE spawned_from_id IS NOT NULL;
