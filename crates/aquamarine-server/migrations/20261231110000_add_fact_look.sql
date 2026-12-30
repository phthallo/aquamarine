-- The strongest lock that each change below needs, in the order in which a new
-- member locks these tables. None on `accounts`: a server that reads facts locks
-- that after `facts`, and one that saves preferences after `memberships`.
LOCK TABLE memberships, facts IN ACCESS EXCLUSIVE MODE;

-- "Find facts in my notes" (`routes/ai/fact_look.rs`). `facts_asked_on`: the
-- day, in the workspace's zone, of the last look. `facts_from`: the lines
-- written since then may be sent, from 30 days before it was turned on.
ALTER TABLE memberships
  ADD COLUMN facts_asked_on date,
  ADD COLUMN facts_from timestamp(6) without time zone;

-- For a fact that a model found, the `line_key` of its line in `fact_lines`,
-- and null for one that the rules found. A server without the look reads both
-- alike, and drops those of the model when it reads their note again.
ALTER TABLE facts ADD COLUMN line_key text;

-- The lines that were sent, so that none goes twice, also from another note.
-- `line_key` is a SHA-256 of the workspace and the words. No words are kept.
CREATE TABLE fact_lines (
  membership_id uuid NOT NULL REFERENCES memberships (id) ON DELETE CASCADE,
  line_key text NOT NULL,
  PRIMARY KEY (membership_id, line_key)
);
