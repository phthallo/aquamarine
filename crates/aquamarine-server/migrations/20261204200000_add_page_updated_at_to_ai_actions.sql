-- The note's updated_at when a proposed edit of it was made, or last shown
-- again; accepting the edit after the note changed shows it again instead.
ALTER TABLE ai_actions ADD COLUMN page_updated_at timestamp(6) without time zone;
