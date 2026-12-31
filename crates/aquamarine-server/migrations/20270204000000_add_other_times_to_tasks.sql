-- The times of a task beside the next one, which stays in scheduled_at.
-- time_id is the id of the time in scheduled_at; null is the task's own id.
ALTER TABLE tasks ADD COLUMN time_id uuid;
ALTER TABLE tasks ADD COLUMN other_times jsonb DEFAULT '[]'::jsonb NOT NULL;
CREATE INDEX index_tasks_on_other_times ON tasks (account_id) WHERE other_times <> '[]'::jsonb;
