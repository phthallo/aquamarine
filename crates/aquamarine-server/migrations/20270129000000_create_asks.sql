-- One row for each card in Needs you that something asked a member by itself
-- (`routes/asks.rs`), by which the one limit for all of them counts. `key`
-- says what it is about, with ids of records and a year, so that a moment is
-- asked about once. `card` has what it shows; it is null where records are
-- end-to-end encrypted, as the device draws it there, and for a card that is
-- kept elsewhere, such as a question about the member. `outcome` is null
-- while it waits. `forgiven`: the member turned the kind on again after this
-- dismissal, so it no longer pauses it.
CREATE TABLE asks (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind character varying NOT NULL CHECK (kind IN ('dates', 'people', 'periods', 'you', 'other')),
  key character varying NOT NULL CHECK (length(key) <= 200),
  card jsonb,
  until date,
  outcome character varying CHECK (outcome IN ('answered', 'dismissed', 'withdrawn')),
  forgiven boolean NOT NULL DEFAULT false,
  created_at timestamp(6) without time zone NOT NULL,
  decided_at timestamp(6) without time zone
);
CREATE UNIQUE INDEX index_asks_on_member_and_key ON asks (account_id, user_id, key);
CREATE INDEX index_asks_on_user_id ON asks (user_id, created_at);

ALTER TABLE member_questions ADD COLUMN forgiven boolean NOT NULL DEFAULT false;

-- The day, in the member's zone, that the server last looked for a moment.
ALTER TABLE memberships ADD COLUMN asks_checked_on date;
