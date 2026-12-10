-- Two change starts with the same action on different extension collections
-- are different starts.
DROP INDEX index_workflow_starts_on_change;
CREATE UNIQUE INDEX index_workflow_starts_on_change ON workflow_starts
    (workflow_id, kind, on_record, on_action, COALESCE(extension_id, ''), COALESCE(collection, ''))
    WHERE kind = 'change';

-- The workflows job looks for proposals past their 30 days every minute.
CREATE INDEX index_workflows_on_proposed_at ON workflows (proposed_at)
    WHERE proposed_by IS NOT NULL;
