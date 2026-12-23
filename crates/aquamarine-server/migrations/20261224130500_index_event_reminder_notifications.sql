-- The reminders job looks for the ones sent in the last hour every minute
-- (`reminders::withdraw_moved`).
CREATE INDEX index_notifications_on_event_reminder_created_at ON notifications (created_at)
  WHERE kind = 'event_reminder';
