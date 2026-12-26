-- Where a workflow's step "Get what's new" goes on in each source. `source`
-- names one fixed read with the labels or repositories the member chose, such
-- as `gmail:inbox:work` or `github:assigned:mona/notes`. `position` has times
-- and, inside one second with many items, the page to ask for next: a number,
-- or Gmail's own token. No column holds what a source answered.
CREATE TABLE workflow_positions (
    workflow_id uuid NOT NULL,
    server_id uuid NOT NULL,
    source character varying NOT NULL,
    position character varying NOT NULL,
    CONSTRAINT workflow_positions_pkey PRIMARY KEY (workflow_id, source),
    CONSTRAINT fk_workflow_positions_workflow FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
    CONSTRAINT fk_workflow_positions_server FOREIGN KEY (server_id) REFERENCES remote_mcp_servers(id) ON DELETE CASCADE
);
CREATE INDEX index_workflow_positions_on_server_id ON workflow_positions (server_id);

-- What the step gave a workflow's runs: `key` is a keyed hash of a mail's id,
-- or of an issue or pull request with the time it changed. Kept without an
-- end, as an answer in an old thread shows all its mails again.
CREATE TABLE workflow_given (
    workflow_id uuid NOT NULL,
    server_id uuid NOT NULL,
    key bytea NOT NULL,
    CONSTRAINT workflow_given_pkey PRIMARY KEY (workflow_id, key),
    CONSTRAINT fk_workflow_given_workflow FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
    CONSTRAINT fk_workflow_given_server FOREIGN KEY (server_id) REFERENCES remote_mcp_servers(id) ON DELETE CASCADE
);
CREATE INDEX index_workflow_given_on_server_id ON workflow_given (server_id);

-- When changes and outside asks started a run that found nothing new and was
-- deleted since, so that it still counts toward the limit of runs in 24 hours.
CREATE TABLE workflow_empty_starts (
    workflow_id uuid NOT NULL,
    started_at timestamp(6) without time zone NOT NULL,
    limited boolean NOT NULL,
    CONSTRAINT fk_workflow_empty_starts_workflow FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
);
CREATE INDEX index_workflow_empty_starts_on_workflow_id_and_started_at
    ON workflow_empty_starts (workflow_id, started_at);
