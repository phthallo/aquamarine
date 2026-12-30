-- The strongest lock that the references need, `pages` before `accounts` as in
-- create_facts, and then that of the change below. A server that saves a note or
-- an answer between them would deadlock with this.
LOCK TABLE pages, accounts IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE fact_answers IN ACCESS EXCLUSIVE MODE;

-- `answer` is 'hidden' ("Not right"), or for the question "Still true?" 'asked',
-- 'kept' or 'ended'. A server without the question reads only 'hidden'.
ALTER TABLE fact_answers
  -- The last day whose lines 'ended' is about. One written later counts anew.
  ADD COLUMN through date,
  -- The answer that 'hidden' took the place of, for its Undo.
  ADD COLUMN before jsonb;

-- What the model said of a fact and a newer one that may have made it untrue:
-- 'fine', 'doubtful', or 'unclear' for an answer that couldn't be used. Each pair
-- is sent once. The keys are those of `fact_answers`, so no words are kept.
CREATE TABLE fact_pairs (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  older_key text NOT NULL,
  newer_key text NOT NULL,
  verdict text NOT NULL,
  older_page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  newer_page_id uuid NOT NULL REFERENCES pages (id) ON DELETE CASCADE,
  -- As in `fact_answers`.
  of_person boolean NOT NULL,
  PRIMARY KEY (account_id, older_key, newer_key)
);
CREATE INDEX index_fact_pairs_on_older_page_id ON fact_pairs (older_page_id);
CREATE INDEX index_fact_pairs_on_newer_page_id ON fact_pairs (newer_page_id);
