-- One moved date of a repeating event is two changes: one skips the date and
-- one makes the event in its place. `moved_with`, on the first, is the second,
-- which stands for both; `moves`, on the second, is the first and what the move
-- is (`routes/ai/moved_dates.rs`).
ALTER TABLE ai_actions ADD COLUMN moved_with uuid REFERENCES ai_actions(id) ON DELETE SET NULL;
ALTER TABLE ai_actions ADD COLUMN moves jsonb;
CREATE INDEX index_ai_actions_on_moved_with ON ai_actions (moved_with) WHERE moved_with IS NOT NULL;
