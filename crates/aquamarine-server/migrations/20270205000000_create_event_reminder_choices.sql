-- When a member is reminded of one event, in place of their "Event reminders"
-- setting: minutes before it starts, or null for no reminder. An event without
-- a row here follows the setting. `event_id` has no foreign key, so Undo, which
-- makes a deleted event again under a new id, finds the choices.
CREATE TABLE event_reminder_choices (
  event_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  minutes integer,
  updated_at timestamp NOT NULL,
  PRIMARY KEY (event_id, user_id)
);
CREATE INDEX index_event_reminder_choices_on_account_id ON event_reminder_choices (account_id);
CREATE INDEX index_event_reminder_choices_on_user_id ON event_reminder_choices (user_id);
