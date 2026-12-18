-- A member's saved view shared as a calendar feed. The view itself is the
-- member's `saved_views` preference; this row holds only the SHA-256 of the
-- feed link's secret, so the link is shown once and never stored. Stopping
-- a feed keeps the row with `stopped_at`, so Undo brings the same link back.
CREATE TABLE view_feeds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    membership_id uuid NOT NULL REFERENCES memberships (id) ON DELETE CASCADE,
    view_id character varying NOT NULL,
    token_digest character varying NOT NULL,
    stopped_at timestamp(6) without time zone,
    fetched_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT view_feeds_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_view_feeds_on_token_digest ON view_feeds (token_digest);
CREATE UNIQUE INDEX index_view_feeds_on_membership_id_and_view_id ON view_feeds (membership_id, view_id);
