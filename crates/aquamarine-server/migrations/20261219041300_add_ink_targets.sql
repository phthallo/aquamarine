-- Handwriting on calendar events, calendar days and extension records
-- (routes/ink.rs). A day has no row of its own: its ink is on the
-- workspace (`target_id` is the account) and `field` holds the date. An
-- event's `field` is "block" or "description", with "@" and the date of
-- the occurrence for a repeating event; a record's is the part of the view
-- it was written on.
ALTER TABLE ink DROP CONSTRAINT ink_target_kind_check;
ALTER TABLE ink ADD CONSTRAINT ink_target_kind_check
    CHECK (target_kind IN ('page', 'task', 'event', 'day', 'record'));
CREATE INDEX index_ink_on_target_field ON ink (account_id, target_kind, target_id, field);

CREATE FUNCTION ink_delete_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ink WHERE target_kind = 'event' AND target_id = OLD.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER ink_delete_event
  AFTER DELETE ON calendar_events
  FOR EACH ROW EXECUTE FUNCTION ink_delete_event();

CREATE FUNCTION ink_delete_record() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ink WHERE target_kind = 'record' AND target_id = OLD.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER ink_delete_record
  AFTER DELETE ON extension_records
  FOR EACH ROW EXECUTE FUNCTION ink_delete_record();
