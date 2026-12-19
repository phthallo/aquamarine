-- Earlier settings of a workflow, kept when a save changes them. `settings`
-- is the workflow as the API answers it, without its run state, so a column
-- added to workflows later is kept without a change here.
CREATE TABLE workflow_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    workflow_id uuid NOT NULL,
    settings jsonb NOT NULL,
    -- When a save replaced these settings.
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT workflow_versions_pkey PRIMARY KEY (id),
    CONSTRAINT workflow_versions_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT workflow_versions_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
);
CREATE INDEX index_workflow_versions_on_workflow_id_and_created_at ON workflow_versions (workflow_id, created_at);
CREATE INDEX index_workflow_versions_on_account_id ON workflow_versions (account_id);
