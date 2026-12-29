-- What lines of the members' notes state (`routes/facts.rs`), one row for each
-- line and fact. It goes with its note. `subject` is a reference as links have
-- it (`people/<id>`, `aquamarine/project-<id>`), kept as it was written when the
-- record is merged, or `user/<id>` for the only member of the workspace.
CREATE TABLE facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  subject text NOT NULL,
  relation text NOT NULL,
  value text NOT NULL,
  value_key text NOT NULL,
  starts_on date,
  ends_on date,
  said_on date NOT NULL,
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  -- The line's place in the note, from 0.
  place integer NOT NULL,
  quote text NOT NULL
);
CREATE INDEX index_facts_on_account_id_and_subject ON facts (account_id, subject);
CREATE INDEX index_facts_on_page_id ON facts (page_id);

-- `facts_edited_at` is the `edited_at` of the text that the facts of a note are
-- from. A note is put off, longer each time, before it is read.
ALTER TABLE pages
  ADD COLUMN facts_edited_at timestamp(6) without time zone,
  ADD COLUMN facts_tries smallint NOT NULL DEFAULT 0,
  ADD COLUMN facts_retry_at timestamp(6) without time zone;
-- The notes to read, and those whose facts are to be deleted. A note that may
-- not be read is in neither.
CREATE INDEX index_pages_with_unread_facts ON pages (edited_at)
  WHERE facts_edited_at IS DISTINCT FROM edited_at AND kind = 'page' AND ciphertext IS NULL
    AND archived_at IS NULL AND NOT template AND NOT draft;
CREATE INDEX index_pages_with_unreadable_facts ON pages (id)
  WHERE facts_edited_at IS NOT NULL
    AND (archived_at IS NOT NULL OR ciphertext IS NOT NULL OR template OR draft);
