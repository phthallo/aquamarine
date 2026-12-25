-- The mark of text that has both marks. The nil uuid is text from elsewhere;
-- the max uuid is text from elsewhere and from a service, and always wins. Of
-- two services either one will do, as a run may do the same after both.
CREATE FUNCTION both_outside(a uuid, b uuid) RETURNS uuid
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN a <> b AND LEAST(a, b) = '00000000-0000-0000-0000-000000000000'
    THEN 'ffffffff-ffff-ffff-ffff-ffffffffffff' ELSE GREATEST(a, b) END
$$;
CREATE AGGREGATE all_outside(uuid) (SFUNC = both_outside, STYPE = uuid);

-- As in 20261225094500, but with the marks of the event, its series and its
-- task together.
CREATE OR REPLACE FUNCTION outside_text_from(account uuid, record uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT t.outside_from FROM tasks t WHERE t.id = record AND t.account_id = account
  UNION ALL
  SELECT both_outside(both_outside(s.outside_from, t.outside_from), COALESCE(e.outside_from,
    CASE WHEN e.source <> 'aquamarine' THEN '00000000-0000-0000-0000-000000000000'::uuid END))
  FROM calendar_events e
  LEFT JOIN calendar_events s ON s.id = e.series_id
  LEFT JOIN tasks t ON t.id = e.task_id
  WHERE e.id = record AND e.account_id = account
  LIMIT 1
$$;

-- Also for an event with a mark of its own.
CREATE OR REPLACE FUNCTION keep_outside_on_leaving() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.outside_from := both_outside(NEW.outside_from, outside_text_from(OLD.account_id, OLD.id));
  RETURN NEW;
END;
$$;
DROP TRIGGER keep_outside_on_leaving ON calendar_events;
CREATE TRIGGER keep_outside_on_leaving BEFORE UPDATE ON calendar_events
  FOR EACH ROW WHEN ((OLD.series_id IS NOT NULL AND NEW.series_id IS DISTINCT FROM OLD.series_id)
    OR (OLD.task_id IS NOT NULL AND NEW.task_id IS DISTINCT FROM OLD.task_id))
  EXECUTE FUNCTION keep_outside_on_leaving();
