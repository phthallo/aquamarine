-- The strongest lock that the references need, `pages` before `accounts` as in
-- create_facts. A server that saves a note between the two would deadlock with
-- this.
LOCK TABLE pages, accounts IN SHARE ROW EXCLUSIVE MODE;

-- What members answered about facts from notes (`routes/facts.rs`). `fact_key`
-- is a SHA-256 of what the fact says, so an answer holds however often its note
-- is read again. No words are kept. It goes with the note it was given on.
CREATE TABLE fact_answers (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  fact_key text NOT NULL,
  answer text NOT NULL,
  page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  -- The fact is about a person or names one: it goes when people become
  -- end-to-end encrypted.
  of_person boolean NOT NULL,
  -- The same for the keys of one press, which Undo takes back together.
  answered_at timestamp(6) without time zone NOT NULL,
  PRIMARY KEY (account_id, fact_key)
);
CREATE INDEX index_fact_answers_on_page_id ON fact_answers (page_id);
