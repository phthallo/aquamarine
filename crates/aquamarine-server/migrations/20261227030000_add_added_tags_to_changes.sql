-- The tags a change put on its record, and for one that an AI run made the
-- run, so that a workflow that waits for a tag starts once and never from its
-- own runs.
ALTER TABLE changes ADD COLUMN added_tags uuid[];
ALTER TABLE changes ADD COLUMN run_id uuid;
CREATE INDEX index_changes_on_added_tags ON changes (account_id, record_type, id)
    WHERE added_tags IS NOT NULL;
