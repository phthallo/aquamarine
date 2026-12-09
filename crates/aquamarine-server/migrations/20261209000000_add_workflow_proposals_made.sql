-- One row for each workflow a session proposed, kept when the proposal is
-- withdrawn, for the limit of proposals one client makes in 24 hours.
CREATE TABLE workflow_proposals_made (
    session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    created_at timestamp NOT NULL
);
CREATE INDEX index_workflow_proposals_made_on_session_id_and_created_at
    ON workflow_proposals_made (session_id, created_at);
