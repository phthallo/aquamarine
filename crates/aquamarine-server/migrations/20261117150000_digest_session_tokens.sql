-- sessions.token holds the SHA-256 (hex) of the token, so the table alone
-- signs no one in. The web app's device token belongs to the session that
-- loaded the page and is deleted with it. A finished GitHub handoff keeps
-- the identity, and the device session is made when the client collects it.
ALTER TABLE sessions ADD COLUMN browser_session_id uuid;
ALTER TABLE sessions ADD CONSTRAINT fk_sessions_browser_session
    FOREIGN KEY (browser_session_id) REFERENCES sessions(id) ON DELETE CASCADE;
CREATE INDEX index_sessions_on_browser_session_id ON sessions (browser_session_id);
DELETE FROM sessions WHERE kind = 'device' AND name = 'Web app';
UPDATE sessions SET token = encode(sha256(convert_to(token, 'UTF8')), 'hex');

DELETE FROM pending_sign_ins;
ALTER TABLE pending_sign_ins DROP COLUMN session_id;
ALTER TABLE pending_sign_ins ADD COLUMN identity_id uuid
    REFERENCES identities(id) ON DELETE CASCADE;
