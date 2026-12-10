-- What the member chose for one of their clients on one workflow: `full`
-- when its writes start full runs, `limited` when they chose to keep it
-- limited, `told` once they were told it started a limited run.
CREATE TABLE workflow_clients (
    workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    access text NOT NULL CHECK (access IN ('full', 'limited', 'told')),
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    PRIMARY KEY (workflow_id, session_id)
);
CREATE INDEX index_workflow_clients_on_session_id ON workflow_clients (session_id);

ALTER TABLE notifications ADD COLUMN data jsonb;
