CREATE TABLE workflow_starts (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    position integer NOT NULL,
    kind text NOT NULL,
    days text,
    run_at time,
    every_hours integer,
    on_record text,
    on_action text,
    next_run_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX index_workflow_starts_on_workflow_id ON workflow_starts (workflow_id);
CREATE INDEX index_workflow_starts_on_next_run_at ON workflow_starts (next_run_at)
    WHERE next_run_at IS NOT NULL;
CREATE UNIQUE INDEX index_workflow_starts_on_change ON workflow_starts
    (workflow_id, kind, on_record, on_action) WHERE kind = 'change';

-- A task's status moving to done is logged as `updated`; this tells it apart
-- for the start "a task is completed".
ALTER TABLE changes ADD COLUMN finished boolean NOT NULL DEFAULT false;

INSERT INTO workflow_starts (workflow_id, position, kind, days, run_at, every_hours, on_record,
    on_action, next_run_at, created_at)
SELECT id, 0, trigger,
    CASE WHEN trigger = 'schedule' THEN days END,
    CASE WHEN trigger = 'schedule' THEN run_at END,
    CASE WHEN trigger = 'interval' THEN every_hours END,
    CASE WHEN trigger = 'change' THEN on_record END,
    CASE WHEN trigger = 'change' THEN on_action END,
    CASE WHEN trigger IN ('schedule', 'interval') THEN next_run_at END,
    created_at
FROM workflows WHERE trigger <> 'manual';

DROP INDEX index_workflows_on_change_trigger;
DROP INDEX index_workflows_on_next_run_at;
ALTER TABLE workflows
    DROP COLUMN trigger,
    DROP COLUMN days,
    DROP COLUMN run_at,
    DROP COLUMN every_hours,
    DROP COLUMN on_record,
    DROP COLUMN on_action,
    DROP COLUMN next_run_at;
