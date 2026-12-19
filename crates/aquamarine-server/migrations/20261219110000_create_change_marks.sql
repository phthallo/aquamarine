-- Change marks (G9) and edit etiquette (G11).

-- When each member last opened the marks of a record. Changes made after it
-- are unseen and show as marks; History keeps every change either way.
CREATE TABLE record_seen (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    seen_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT record_seen_pkey PRIMARY KEY (account_id, user_id, record_type, record_id)
);
ALTER TABLE record_seen ADD CONSTRAINT fk_record_seen_membership FOREIGN KEY (user_id, account_id) REFERENCES memberships(user_id, account_id) ON DELETE CASCADE;

-- The record a member has open on screen, with a short lease the app renews
-- while the member uses it. Only ids are kept, so sealed records stay sealed.
CREATE TABLE record_views (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    focused boolean NOT NULL DEFAULT false,
    expires_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT record_views_pkey PRIMARY KEY (account_id, user_id, record_type, record_id)
);
CREATE INDEX index_record_views_on_record ON record_views (account_id, record_type, record_id);
ALTER TABLE record_views ADD CONSTRAINT fk_record_views_membership FOREIGN KEY (user_id, account_id) REFERENCES memberships(user_id, account_id) ON DELETE CASCADE;

-- The run writing a record. Another run's write to it waits until the lease
-- ends.
CREATE TABLE record_locks (
    account_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    holder uuid NOT NULL,
    expires_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT record_locks_pkey PRIMARY KEY (account_id, record_type, record_id)
);
ALTER TABLE record_locks ADD CONSTRAINT fk_record_locks_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;

-- An agent's change held because its record was in use: when it was held.
-- It is saved once the record is idle, or becomes a proposal if the record
-- changed meanwhile.
ALTER TABLE ai_actions ADD COLUMN agent_pending timestamp(6) without time zone;
CREATE INDEX index_ai_actions_held ON ai_actions (agent_pending) WHERE agent_pending IS NOT NULL;
