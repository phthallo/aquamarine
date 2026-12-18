-- A notification held back from one member during their quiet hours or
-- until their digest. `released_at` is set once they get it; the row stays
-- so that the member's copy is dated from then.
CREATE TABLE notification_holds (
    notification_id uuid NOT NULL,
    user_id uuid NOT NULL,
    release_at timestamp(6) without time zone NOT NULL,
    released_at timestamp(6) without time zone,
    CONSTRAINT notification_holds_pkey PRIMARY KEY (notification_id, user_id)
);
ALTER TABLE notification_holds ADD CONSTRAINT fk_notification_holds_notification FOREIGN KEY (notification_id) REFERENCES notifications(id) ON DELETE CASCADE;
ALTER TABLE notification_holds ADD CONSTRAINT fk_notification_holds_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX index_notification_holds_unreleased ON notification_holds (release_at) WHERE released_at IS NULL;

-- One row per event occurrence a member was reminded of, so that the
-- reminder is sent once. The reminder job deletes rows a day after the
-- occurrence started.
CREATE TABLE event_reminders (
    event_id uuid NOT NULL,
    user_id uuid NOT NULL,
    starts_at timestamp(6) without time zone NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT event_reminders_pkey PRIMARY KEY (event_id, user_id, starts_at)
);
ALTER TABLE event_reminders ADD CONSTRAINT fk_event_reminders_event FOREIGN KEY (event_id) REFERENCES calendar_events(id) ON DELETE CASCADE;
ALTER TABLE event_reminders ADD CONSTRAINT fk_event_reminders_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX index_event_reminders_on_starts_at ON event_reminders (starts_at);
