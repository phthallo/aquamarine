-- Lines that a newer note contradicts (`routes/ai/note_conflicts.rs`), beside
-- the same columns for the note "Memory" (20261227060000).
-- `conflicts_dismissed`: for each pair whose change was dismissed or undone in
-- a run that was deleted since, a digest of the older line, the id of the newer
-- note and when that was last edited.
ALTER TABLE memberships
  ADD COLUMN conflicts_checked_on date,
  ADD COLUMN conflicts_read_to timestamp(6) without time zone,
  ADD COLUMN conflicts_dismissed text[] NOT NULL DEFAULT '{}';
