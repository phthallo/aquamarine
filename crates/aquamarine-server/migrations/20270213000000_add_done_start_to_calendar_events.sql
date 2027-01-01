-- The start of the occurrence of an event that a member finished on Today. The
-- event is done while it starts then: its next occurrence isn't, nor is an
-- event moved to another time. Null: not finished.
ALTER TABLE calendar_events ADD COLUMN done_start timestamp;
