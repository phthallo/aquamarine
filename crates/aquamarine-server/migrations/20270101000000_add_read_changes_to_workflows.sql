-- The place up to which a workflow has read what changed (`changes_since`):
-- for each kind, such as "note", the id of a row of `changes`. It moves in the
-- transaction that marks a run done.
ALTER TABLE workflows ADD COLUMN read_changes jsonb DEFAULT '{}'::jsonb NOT NULL;

-- What a deleted task, event or extension record was called, for the same
-- tool, as the row is gone. An extension record's is encrypted at rest like its
-- `data`. None for a note, which leaves nothing behind once deleted for good,
-- nor for an end-to-end encrypted record. Goes with the row after 90 days.
ALTER TABLE changes ADD COLUMN title text;
