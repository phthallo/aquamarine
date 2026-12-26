-- What Meeting prep knew of the note when it was removed, so that it still
-- does when it is added again (`routes/ai/meeting_notes.rs`, `keep`):
-- `prepared`, the lines it wrote before a meeting, and `decided`, the quotes
-- of the suggestions that were accepted, dismissed or undone. Never answered.
ALTER TABLE pages ADD COLUMN meeting_record jsonb;
