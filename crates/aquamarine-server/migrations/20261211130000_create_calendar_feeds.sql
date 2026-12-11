-- Calendars subscribed to by ICS or webcal link. `url` is encrypted with the
-- server key, since a "secret address" works as a password; `url_digest`
-- (an HMAC of the URL) keeps one workspace from adding the same feed twice.
CREATE TABLE calendar_feeds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    name character varying NOT NULL,
    url text NOT NULL,
    url_digest character varying NOT NULL,
    colour character varying NOT NULL,
    visible boolean DEFAULT true NOT NULL,
    etag character varying,
    last_modified character varying,
    synced_at timestamp(6) without time zone,
    checked_at timestamp(6) without time zone,
    failures integer DEFAULT 0 NOT NULL,
    error character varying,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT calendar_feeds_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_calendar_feeds_on_account_id_and_url_digest
    ON calendar_feeds (account_id, url_digest);

-- A feed's occurrences, each a row of its own with source 'feed'.
ALTER TABLE calendar_events
    ADD COLUMN feed_id uuid REFERENCES calendar_feeds (id) ON DELETE CASCADE;
CREATE INDEX index_calendar_events_on_feed_id ON calendar_events (feed_id) WHERE feed_id IS NOT NULL;
