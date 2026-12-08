-- A workflow an extension's manifest declares: `extension_id` names the
-- extension and `extension_key` the workflow's id in its manifest. Both are
-- null for a workflow the member made.
ALTER TABLE workflows
    ADD COLUMN extension_id text,
    ADD COLUMN extension_key text,
    -- `device`: the scheduler only marks the workflow due, and one of the
    -- member's open apps claims it and starts the run with the notes it
    -- decrypted. A live workflow key copy makes it run on the server.
    ADD COLUMN runs_on text NOT NULL DEFAULT 'server',
    ADD COLUMN claimed_until timestamp(6) without time zone,
    ADD COLUMN claimed_by uuid,
    ADD CONSTRAINT workflows_runs_on CHECK (runs_on IN ('server', 'device')),
    ADD CONSTRAINT workflows_extension_together
        CHECK ((extension_id IS NULL) = (extension_key IS NULL));

CREATE UNIQUE INDEX index_workflows_on_extension
    ON workflows (account_id, user_id, extension_id, extension_key)
    WHERE extension_id IS NOT NULL;
