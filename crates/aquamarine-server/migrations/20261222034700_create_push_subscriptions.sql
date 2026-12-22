-- A device's web push subscription (`src/push.rs`), one per session, for the
-- workspace that device last had open. `endpoint` and `auth` are encrypted
-- with the server's key. `endpoint_digest` is the endpoint's SHA-256, so
-- that a browser that signs in again replaces its old row.
CREATE TABLE push_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    endpoint text NOT NULL,
    endpoint_digest character varying NOT NULL,
    p256dh character varying NOT NULL,
    auth text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    last_ok_at timestamp(6) without time zone,
    CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_push_subscriptions_on_session_id ON push_subscriptions (session_id);
CREATE UNIQUE INDEX index_push_subscriptions_on_endpoint_digest ON push_subscriptions (endpoint_digest);
CREATE INDEX index_push_subscriptions_on_account_id_and_user_id ON push_subscriptions (account_id, user_id);
-- Signing out, or leaving the workspace, drops the row.
ALTER TABLE push_subscriptions ADD CONSTRAINT fk_push_subscriptions_session FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE;
ALTER TABLE push_subscriptions ADD CONSTRAINT fk_push_subscriptions_membership FOREIGN KEY (user_id, account_id) REFERENCES memberships(user_id, account_id) ON DELETE CASCADE;
