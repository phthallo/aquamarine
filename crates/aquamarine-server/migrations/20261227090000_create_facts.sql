-- The strongest locks this needs, before the weaker ones of the references. A
-- server that saves a note between the two would deadlock with this.
LOCK TABLE pages, accounts, memberships IN ACCESS EXCLUSIVE MODE;

-- What lines of the members' notes state (`routes/facts.rs`), one row for each
-- line and fact. It goes with its note. `subject` is a reference as links have
-- it (`people/<id>`, `aquamarine/project-<id>`), kept as it was written when the
-- record is merged, or `user/<id>` for the member of a workspace that never had
-- another.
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
CREATE INDEX index_pages_with_unread_facts ON pages (facts_tries, edited_at DESC)
  WHERE facts_edited_at IS DISTINCT FROM edited_at AND kind = 'page' AND ciphertext IS NULL
    AND archived_at IS NULL AND NOT template AND NOT draft;
CREATE INDEX index_pages_with_unreadable_facts ON pages (id)
  WHERE facts_edited_at IS NOT NULL
    AND (archived_at IS NOT NULL OR ciphertext IS NOT NULL OR template OR draft);

-- Whether the workspace has or had a second member. "I" in its notes can then
-- be anyone, as text is copied from one note to another.
ALTER TABLE accounts ADD COLUMN had_second_member boolean NOT NULL DEFAULT false;

-- A trigger, so that a server without facts that runs at the same time sets it
-- too. Whoever adds a member has locked the workspace's row.
CREATE FUNCTION second_member_joined() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM memberships
      WHERE account_id = NEW.account_id AND user_id <> NEW.user_id) THEN
    UPDATE accounts SET had_second_member = true
      WHERE id = NEW.account_id AND NOT had_second_member;
    DELETE FROM facts WHERE account_id = NEW.account_id AND subject LIKE 'user/%';
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER second_member_joined AFTER INSERT ON memberships
  FOR EACH ROW EXECUTE FUNCTION second_member_joined();

-- Of a second member who left before this, a note they were the last to edit or
-- a change in the log can be left. `edited_by` is only set with several members.
UPDATE accounts SET had_second_member = true WHERE id IN (
  SELECT account_id FROM memberships GROUP BY account_id HAVING count(*) > 1
  UNION SELECT account_id FROM pages WHERE edited_by IS NOT NULL
  UNION SELECT c.account_id
    FROM (SELECT DISTINCT account_id, writer_identity_id FROM changes
      WHERE writer_identity_id IS NOT NULL) c
    WHERE NOT EXISTS (SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
      WHERE m.account_id = c.account_id AND u.identity_id = c.writer_identity_id));
