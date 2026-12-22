-- Changes to scheduled tasks wait in `calendar_pushes` as well. `event_id` is
-- then the task's id, and `description` stands for the task's notes.
ALTER TABLE calendar_pushes ADD COLUMN record_type text DEFAULT 'CalendarEvent' NOT NULL;
ALTER TABLE calendar_pushes ADD CONSTRAINT calendar_pushes_record_type CHECK (record_type IN ('CalendarEvent', 'Task'));

-- What changed on linked tasks since Google last got them, which the change
-- log still knows: without a row a pull takes Google's older values. A pull
-- wrote the time as well, so only later changes to it count.
INSERT INTO calendar_pushes (account_id, connection_id, event_id, record_type, action, fields, external_id, external_calendar_id, created_at, updated_at)
SELECT account_id, connection_id, record_id, 'Task',
       CASE WHEN gone THEN 'deleted' ELSE 'updated' END,
       fields,
       CASE WHEN gone THEN external_id END,
       CASE WHEN gone THEN external_calendar_id END,
       now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
FROM (
    SELECT l.account_id, l.connection_id, l.record_id, l.external_id, l.external_calendar_id,
           t.id IS NULL AS gone,
           array_remove(ARRAY[
               CASE WHEN bool_or('title' = ANY (c.fields)) THEN 'title' END,
               CASE WHEN bool_or('notes' = ANY (c.fields)) THEN 'description' END,
               CASE WHEN bool_or(c.fields && ARRAY['scheduled_at', 'duration_minutes']
                                 AND c.created_at > COALESCE(l.pulled_at, l.created_at)) THEN 'time' END,
               CASE WHEN bool_or('status' = ANY (c.fields)) THEN 'status' END
           ], NULL) AS fields
    FROM sync_links l
    JOIN connections k ON k.id = l.connection_id AND k.provider = 'google_calendar'
    JOIN changes c ON c.account_id = l.account_id AND c.record_type = 'Task' AND c.record_id = l.record_id
        AND c.created_at > COALESCE(l.pushed_at, l.created_at)
        AND c.client IS DISTINCT FROM 'google_calendar'
    LEFT JOIN tasks t ON t.id = l.record_id
    WHERE l.record_type = 'Task'
    GROUP BY l.id, t.id
) changed
WHERE gone OR fields <> '{}';
