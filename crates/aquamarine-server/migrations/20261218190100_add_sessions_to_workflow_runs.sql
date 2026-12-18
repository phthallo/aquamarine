-- A session is a chain of workflow runs that carry their work over in a plan
-- note. `ai_runs.session_id` is the id of the session's first run; it is not
-- a sign-in session, and has no foreign key so that a run can be deleted.
ALTER TABLE ai_runs ADD COLUMN session_id uuid;
CREATE INDEX index_ai_runs_on_session_id ON ai_runs (session_id) WHERE session_id IS NOT NULL;

-- The session a workflow continues, and when its next run is due. Cleared
-- when that run starts or is skipped.
ALTER TABLE workflows
    ADD COLUMN session_id uuid,
    ADD COLUMN session_next_at timestamp(6) without time zone;
CREATE INDEX index_workflows_on_session_next_at ON workflows (session_next_at)
    WHERE session_next_at IS NOT NULL;
