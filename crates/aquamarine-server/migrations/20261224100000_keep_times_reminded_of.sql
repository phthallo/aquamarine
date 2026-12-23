-- The times a task's reminder was already sent for, so a task moved away and
-- back is not reminded of the same time twice (`reminders.rs`).
ALTER TABLE tasks ADD COLUMN reminded_for text[] NOT NULL DEFAULT '{}';
