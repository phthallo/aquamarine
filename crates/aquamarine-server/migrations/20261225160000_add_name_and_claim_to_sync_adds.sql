-- A service that has already added a record answers a repeat without its id.
-- The record is then looked for among what the service got during an attempt.
-- `name`: the one the record was first sent with.
-- `cursor`: a sync token from before the first attempt, or `*` when none is known.
-- `retried_at`: when each attempt after the first began.
-- `sent`: a keyed digest of each field that every attempt sent alike, to tell what was edited since.
-- `unmatched`: it was not found for certain, so it is never sent again.
-- `claimed_until`: one attempt at a time sends the record, until then at most.
ALTER TABLE sync_adds ADD COLUMN name text;
ALTER TABLE sync_adds ADD COLUMN cursor text NOT NULL DEFAULT '*';
ALTER TABLE sync_adds ADD COLUMN retried_at timestamp(6) without time zone[] NOT NULL DEFAULT '{}';
ALTER TABLE sync_adds ADD COLUMN unmatched boolean NOT NULL DEFAULT false;
ALTER TABLE sync_adds ADD COLUMN claimed_until timestamp(6) without time zone;
ALTER TABLE sync_adds ADD COLUMN sent jsonb;
