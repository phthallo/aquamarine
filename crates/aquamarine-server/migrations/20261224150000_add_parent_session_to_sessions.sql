-- The session of the app that made the capture box's token, which ends with
-- it. One token for each app session and workspace.
ALTER TABLE sessions ADD COLUMN parent_session_id uuid;
ALTER TABLE sessions ADD CONSTRAINT fk_sessions_parent_session
    FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX index_sessions_on_parent_session_id_and_account_id
    ON sessions (parent_session_id, account_id);
