-- When each field in `fields` was changed on an event while sending was off,
-- in milliseconds since 1970. Google's value replaces such a field if Google
-- changed it later.
ALTER TABLE calendar_pushes ADD COLUMN edited_off jsonb DEFAULT '{}'::jsonb NOT NULL;

-- A keyed digest of each field of an event as Google last had it, which shows
-- the fields Google changed since. Null until the event is next read or sent.
ALTER TABLE sync_links ADD COLUMN external_fields jsonb;
