-- The last length a request set on a task (never one Autoplan or focus
-- gave it), and how long the person says it took once done
-- (`aquamarine_core::estimate`).
ALTER TABLE tasks ADD COLUMN estimated_minutes integer, ADD COLUMN actual_minutes integer;
