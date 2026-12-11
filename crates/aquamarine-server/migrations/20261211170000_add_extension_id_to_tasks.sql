-- The extension whose own token made the task, so that token may delete it
-- and no other task.
ALTER TABLE tasks ADD COLUMN extension_id character varying;
