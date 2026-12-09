-- What the member chose for a provider's sync on one workflow, as
-- `workflow_clients` keeps it for a client.
CREATE TABLE workflow_integrations (
    workflow_id uuid NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('todoist', 'slack', 'google_calendar')),
    access text NOT NULL CHECK (access IN ('full', 'limited', 'told')),
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    PRIMARY KEY (workflow_id, provider)
);
