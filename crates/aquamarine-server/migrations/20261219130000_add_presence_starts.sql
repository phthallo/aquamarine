-- A start on a change of the owner's presence: back, away, asleep,
-- focus_start or focus_end. last_presence is the state the job last saw for
-- the start; null until the first look, which only records it.
ALTER TABLE workflow_starts ADD COLUMN on_presence character varying;
ALTER TABLE workflow_starts ADD COLUMN last_presence character varying;
