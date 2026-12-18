-- The earlier changes of a run whose records a proposed change uses, named
-- as new:<id> in its arguments until they are accepted. Kept after the ids
-- are resolved, so that undo and dismiss can follow them.
ALTER TABLE ai_actions ADD COLUMN depends_on uuid[] NOT NULL DEFAULT '{}';
CREATE INDEX index_ai_actions_on_depends_on ON ai_actions USING gin (depends_on)
  WHERE cardinality(depends_on) > 0;
