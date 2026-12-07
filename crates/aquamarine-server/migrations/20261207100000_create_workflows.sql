CREATE TABLE workflows (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL,
    instructions text NOT NULL,
    saves boolean DEFAULT false NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    remote_server_ids uuid[] DEFAULT '{}' NOT NULL,
    fetches boolean DEFAULT false NOT NULL,
    failures integer DEFAULT 0 NOT NULL,
    trigger text DEFAULT 'manual' NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX index_workflows_on_account_id_and_user_id ON workflows (account_id, user_id);

ALTER TABLE ai_runs ADD COLUMN workflow_id uuid REFERENCES workflows(id) ON DELETE CASCADE;
CREATE INDEX index_ai_runs_on_workflow_id_and_created_at ON ai_runs (workflow_id, created_at);
