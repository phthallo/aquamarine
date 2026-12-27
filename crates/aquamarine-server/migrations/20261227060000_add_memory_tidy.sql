-- Tidy-ups of the note "Memory" (`routes/ai/memory_tidy.rs`).
-- `memory_checked_on`: the day, in the workspace's zone, of the last pass.
-- `memory_read_to`: when the last good pass started; notes changed since are
-- new to the next. `memory_dismissed`: digests of the lines whose change was
-- dismissed or undone in a run that was deleted since.
ALTER TABLE memberships
  ADD COLUMN memory_checked_on date,
  ADD COLUMN memory_read_to timestamp(6) without time zone,
  ADD COLUMN memory_dismissed text[] NOT NULL DEFAULT '{}';

-- What a change to the note was suggested from: `key`, the digest of its line,
-- the headings (`path`) and the text and items (`under`) it stands under, and
-- for a newer note its id (`note`), `title` and the version read (`seen`).
ALTER TABLE ai_actions ADD COLUMN memory jsonb;
CREATE INDEX index_ai_actions_on_memory ON ai_actions (account_id, user_id) WHERE memory IS NOT NULL;
