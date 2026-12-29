-- What the members' own lines state (`routes/facts.rs`), one row for each line
-- that states it. It goes with its note, or with the run that holds the message
-- it is from. `subject` is a reference as links have it (`people/<id>`,
-- `aquamarine/project-<id>`), kept as it was written when the record is merged,
-- or `user/<id>` for the member who wrote the line.
CREATE TABLE facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  subject text NOT NULL,
  relation text NOT NULL,
  value text NOT NULL,
  value_key text NOT NULL,
  starts_on date,
  ends_on date,
  said_on date NOT NULL,
  page_id uuid REFERENCES pages (id) ON DELETE CASCADE,
  run_id uuid REFERENCES ai_runs (id) ON DELETE CASCADE,
  line_key text NOT NULL,
  paragraph text NOT NULL,
  -- The line's place in the note, from 0.
  place integer NOT NULL,
  quote text NOT NULL,
  made_by text NOT NULL CHECK (made_by IN ('rule', 'model')),
  sure boolean NOT NULL,
  is_change boolean NOT NULL,
  -- The value may be no place or employer, unless another line tells.
  is_guess boolean NOT NULL,
  created_at timestamp(6) without time zone NOT NULL,
  CHECK (num_nonnulls(page_id, run_id) = 1)
);
CREATE INDEX index_facts_on_account_id_and_subject ON facts (account_id, subject, relation);
CREATE INDEX index_facts_on_user_id ON facts (user_id);
CREATE INDEX index_facts_on_page_id ON facts (page_id);
CREATE INDEX index_facts_on_run_id ON facts (run_id);

-- The lines that members wrote themselves, each by a digest of its text and
-- what it stands under, and when the rules and a model read it. `user_id` has
-- no foreign key: a save holds the note's row, and may not wait for a member's.
CREATE TABLE fact_lines (
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  paragraph text NOT NULL,
  user_id uuid NOT NULL,
  written_at timestamp(6) without time zone NOT NULL,
  rules_at timestamp(6) without time zone,
  model_at timestamp(6) without time zone,
  -- A line is put off, longer each time, before it is read.
  tries smallint NOT NULL DEFAULT 0,
  retry_at timestamp(6) without time zone,
  PRIMARY KEY (page_id, paragraph)
);
CREATE INDEX index_fact_lines_unread ON fact_lines (written_at) WHERE rules_at IS NULL;

-- `edited_at` of the text that the facts and lines of a note are about. A server
-- without facts changes a note and not this.
ALTER TABLE pages ADD COLUMN facts_edited_at timestamp(6) without time zone;
CREATE INDEX index_pages_with_old_facts ON pages (id)
  WHERE facts_edited_at <> edited_at OR facts_edited_at IS NOT NULL AND ciphertext IS NOT NULL;

-- When the notes that a member wrote before were looked through, once.
ALTER TABLE memberships
  ADD COLUMN facts_looked_back_at timestamp(6) without time zone,
  ADD COLUMN facts_look_back_tries smallint NOT NULL DEFAULT 0,
  ADD COLUMN facts_look_back_retry_at timestamp(6) without time zone;
