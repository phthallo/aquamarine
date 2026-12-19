-- One row each time background work interrupted a member: a notification
-- the member's devices show as a system notification. The rows of the
-- member's day, in their time zone, count against `interruption_budget`
-- (`routes/notifications.rs`, `interrupt`). Rows older than 8 days are
-- removed by the same job that releases held notifications.
CREATE TABLE interruptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    notification_id uuid,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT interruptions_pkey PRIMARY KEY (id)
);
ALTER TABLE interruptions ADD CONSTRAINT fk_interruptions_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE interruptions ADD CONSTRAINT fk_interruptions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE interruptions ADD CONSTRAINT fk_interruptions_notification FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE SET NULL;
CREATE INDEX index_interruptions_on_user_id_and_created_at ON interruptions (user_id, created_at);
