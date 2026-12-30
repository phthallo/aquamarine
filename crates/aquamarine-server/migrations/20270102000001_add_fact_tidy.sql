-- The strongest lock that each change below needs, in the order in which a new
-- member locks these tables, as in add_fact_look.
LOCK TABLE memberships, facts, fact_answers IN ACCESS EXCLUSIVE MODE;

-- "Tidy up facts" (`routes/ai/fact_tidy.rs`). `facts_tidied_on`: the day, in
-- the workspace's zone, of the last pass. `facts_tidied_to`: when the last good
-- pass started; facts added since are new to the next.
ALTER TABLE memberships
  ADD COLUMN facts_tidied_on date,
  ADD COLUMN facts_tidied_to timestamp(6) without time zone;

-- `added_at` stays when a note is read again and still says the same.
-- `tidy_tries`: the passes in a row that failed with the fact.
ALTER TABLE facts
  ADD COLUMN added_at timestamp(6) without time zone NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  ADD COLUMN tidy_tries smallint NOT NULL DEFAULT 0;

-- For the answer 'same': the key of the fact that this one was merged into.
ALTER TABLE fact_answers ADD COLUMN into_key text;
