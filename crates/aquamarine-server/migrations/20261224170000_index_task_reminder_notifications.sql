-- Each change to a task's title, time, person or status looks for the
-- reminder already sent for it (`reminders::follow_task`).
CREATE INDEX index_notifications_on_task_reminder_path ON notifications (path)
  WHERE kind = 'task_reminder';
