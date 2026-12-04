-- Each member marks a notification read for themselves.
CREATE TABLE notification_reads (
    notification_id uuid NOT NULL,
    user_id uuid NOT NULL,
    read_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT notification_reads_pkey PRIMARY KEY (notification_id, user_id)
);
ALTER TABLE notification_reads ADD CONSTRAINT fk_notification_reads_notification FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE notification_reads ADD CONSTRAINT fk_notification_reads_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE notifications DROP COLUMN read_at;
