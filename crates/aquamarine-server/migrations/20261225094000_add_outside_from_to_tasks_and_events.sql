-- The connection whose service wrote text of this record, for the AI runs that
-- read it. No foreign key: the text stays after a disconnect, and so does this.
-- Text that was only sent to the service and read back unchanged doesn't set it.
ALTER TABLE tasks ADD COLUMN outside_from uuid;
ALTER TABLE calendar_events ADD COLUMN outside_from uuid;

UPDATE tasks t SET outside_from = l.connection_id
FROM sync_links l JOIN connections c ON c.id = l.connection_id
WHERE l.record_type = 'Task' AND l.record_id = t.id AND l.pulled_at IS NOT NULL
  AND c.provider IN ('todoist', 'slack');

UPDATE calendar_events e SET outside_from = l.connection_id
FROM sync_links l
WHERE l.record_type = 'CalendarEvent' AND l.record_id = e.id AND e.source = 'google';
