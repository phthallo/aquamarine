-- What must hold for a workflow's starts to start it: `{clock, match, items}`
-- as `routes/workflow_conditions.rs` stores it. Null when there is none.
ALTER TABLE workflows ADD COLUMN conditions jsonb;
