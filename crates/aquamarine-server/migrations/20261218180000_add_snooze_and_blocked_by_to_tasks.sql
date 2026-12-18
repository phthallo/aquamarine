-- A snoozed task stays out of Today, the task lists and autoplan until
-- `snoozed_until`. `blocked_by` holds the ids of the tasks that must be done
-- first (routes/tasks.rs).
ALTER TABLE tasks ADD COLUMN snoozed_until timestamp(6) without time zone;
ALTER TABLE tasks ADD COLUMN blocked_by uuid[] NOT NULL DEFAULT '{}';
