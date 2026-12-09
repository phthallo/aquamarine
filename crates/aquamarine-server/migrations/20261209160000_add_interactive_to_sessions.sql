-- Whether the session came from the person signing in (the app's own sign-in
-- flows, a browser sign-in, or the web app's token derived from one), as
-- opposed to a token made in Settings > Devices or over OAuth. A device token
-- made before this column cannot be told apart, so it stays false until that
-- device signs in again.
ALTER TABLE sessions ADD COLUMN interactive boolean DEFAULT false NOT NULL;
UPDATE sessions SET interactive = true WHERE kind = 'browser';
UPDATE sessions SET interactive = true
  WHERE kind = 'device' AND browser_session_id IN (SELECT id FROM sessions WHERE kind = 'browser');
