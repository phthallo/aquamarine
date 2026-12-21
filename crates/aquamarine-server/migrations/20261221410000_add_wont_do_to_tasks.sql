ALTER TABLE tasks ADD CONSTRAINT tasks_status_check
    CHECK (status IN ('inbox', 'planned', 'done', 'wont_do')) NOT VALID;
DROP INDEX index_tasks_on_reminder_due;
CREATE INDEX index_tasks_on_reminder_due ON tasks (scheduled_at, due_on)
    WHERE reminder_minutes IS NOT NULL AND reminded_at IS NULL
      AND status NOT IN ('done', 'wont_do');
