ALTER TABLE tasks ADD COLUMN reminder_minutes integer;
ALTER TABLE tasks ADD COLUMN reminder_user_id uuid;
ALTER TABLE tasks ADD COLUMN reminded_at timestamp(6) without time zone;
CREATE INDEX index_tasks_on_reminder_due ON tasks (scheduled_at, due_on)
    WHERE reminder_minutes IS NOT NULL AND reminded_at IS NULL AND status <> 'done';
