-- The clock time that the next occurrence of a repeating task takes, in the
-- workspace's zone, when only this one was moved; null is scheduled_at's own.
ALTER TABLE tasks ADD COLUMN repeat_time time;
