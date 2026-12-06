-- A repeating event's skipped occurrences ("YYYY-MM-DD" joined with commas,
-- on the event's clock), and on an event that replaces one occurrence, the
-- series it belongs to and the date it replaces.
ALTER TABLE calendar_events
    ADD COLUMN excluded_dates text DEFAULT '' NOT NULL,
    ADD COLUMN series_id uuid,
    ADD COLUMN original_date date;
CREATE INDEX index_calendar_events_on_series_id ON calendar_events (series_id) WHERE series_id IS NOT NULL;
