-- Calendar event changes waiting to be sent to Google Calendar, written in
-- the transaction that makes the change, so a failed send loses nothing.
-- Holds field names only, never their text.
CREATE TABLE calendar_pushes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    -- No foreign key: the row outlives a deleted event.
    event_id uuid NOT NULL,
    action text NOT NULL,
    -- `title`, `location`, `description`, `time`, `recurrence` and
    -- `encrypted_text`. On a created event, those edited since.
    fields text[] DEFAULT '{}'::text[] NOT NULL,
    -- Google's copy: of a deleted event, or of a created one from the
    -- moment before the first try to make it.
    external_id character varying,
    external_calendar_id character varying,
    external_version character varying,
    -- Goes up with each change, so a change made during a send is kept.
    revision integer DEFAULT 1 NOT NULL,
    -- Why the change is not sent: `repeating`, `encrypted` or `refused`.
    -- The next change clears it.
    refused text,
    attempted_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT calendar_pushes_pkey PRIMARY KEY (id),
    CONSTRAINT calendar_pushes_action CHECK (action IN ('created', 'updated', 'deleted'))
);
CREATE UNIQUE INDEX index_calendar_pushes_on_connection_and_event ON calendar_pushes (connection_id, event_id);
CREATE INDEX index_calendar_pushes_on_event_id ON calendar_pushes (event_id);
ALTER TABLE calendar_pushes ADD CONSTRAINT fk_calendar_pushes_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE calendar_pushes ADD CONSTRAINT fk_calendar_pushes_connection FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE;

-- One sync at a time for each connection. A lease that runs out frees the
-- connection after a crash.
ALTER TABLE connections ADD COLUMN sync_lease uuid;
ALTER TABLE connections ADD COLUMN sync_lease_until timestamp(6) without time zone;
-- The Google calendar that `sync_cursor` reads.
ALTER TABLE connections ADD COLUMN cursor_calendar_id character varying;
UPDATE connections
SET cursor_calendar_id = COALESCE(NULLIF(btrim(settings->>'calendar_id'), ''), 'primary')
WHERE provider = 'google_calendar';

-- The Google calendar an event is in. Null means the connection's own.
ALTER TABLE sync_links ADD COLUMN external_calendar_id character varying;
UPDATE sync_links
SET external_calendar_id = connections.cursor_calendar_id
FROM connections
WHERE connections.id = sync_links.connection_id AND connections.provider = 'google_calendar';
