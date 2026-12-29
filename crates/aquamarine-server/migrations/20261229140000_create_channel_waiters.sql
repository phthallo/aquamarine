-- The keys that `aq wait` waits with (src/routes/channels/waiters.rs), one for
-- each session name of an agent's token in a workspace. `code_digest` is of the
-- code that is traded for the key, once and until `code_until`. `shown` is what
-- the last look answered, which counts as heard once `aq` says it printed it.
-- `agent_wakes` counts the wakes in a row by agents only, the last at `woken_at`.
CREATE TABLE channel_waiters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  session text NOT NULL,
  code_digest text,
  code_until timestamp(6) without time zone,
  key_digest text,
  shown jsonb,
  agent_wakes integer NOT NULL DEFAULT 0,
  woken_at timestamp(6) without time zone,
  used_at timestamp(6) without time zone NOT NULL,
  FOREIGN KEY (user_id, account_id) REFERENCES memberships (user_id, account_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX index_channel_waiters_on_session ON channel_waiters (session_id, account_id, session);
CREATE UNIQUE INDEX index_channel_waiters_on_code_digest ON channel_waiters (code_digest);
CREATE UNIQUE INDEX index_channel_waiters_on_key_digest ON channel_waiters (key_digest);
CREATE INDEX index_channel_waiters_on_account_id ON channel_waiters (account_id);
CREATE INDEX index_channel_waiters_on_user_id ON channel_waiters (user_id, account_id);
