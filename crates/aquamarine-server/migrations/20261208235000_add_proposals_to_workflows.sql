-- A workflow an outside client proposed: paused, never run, until the member
-- reviews and saves it from a full session. The client's own "Save at once"
-- and "Fetch web pages" are kept apart from the workflow's until then.
ALTER TABLE workflows
    ADD COLUMN proposed_by text,
    ADD COLUMN proposed_session_id uuid,
    ADD COLUMN proposed_at timestamp,
    ADD COLUMN proposed_saves boolean NOT NULL DEFAULT false,
    ADD COLUMN proposed_fetches boolean NOT NULL DEFAULT false;
