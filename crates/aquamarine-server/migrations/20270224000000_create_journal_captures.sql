-- What Capture did with the journal entry stamped `anchor` in a note, for an
-- entry that it made a task or an event from: whether the AI read the entry,
-- and how many of its checkbox lines became tasks. Kept when those are deleted,
-- so that the app doesn't offer their lines again. Nothing of its text. An
-- entry from before this table has no row.
CREATE TABLE journal_captures (
    page_id uuid NOT NULL,
    anchor character varying NOT NULL,
    ai_read boolean NOT NULL,
    tasks integer NOT NULL,
    CONSTRAINT journal_captures_pkey PRIMARY KEY (page_id, anchor),
    CONSTRAINT fk_journal_captures_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
);
-- The journal entry that Capture made an event from, as tasks have it.
ALTER TABLE calendar_events ADD COLUMN page_id uuid;
ALTER TABLE calendar_events ADD COLUMN source_anchor character varying;
ALTER TABLE calendar_events ADD CONSTRAINT fk_calendar_events_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE SET NULL;
CREATE INDEX index_calendar_events_on_page_id ON calendar_events (page_id) WHERE page_id IS NOT NULL;
