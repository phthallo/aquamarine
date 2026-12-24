-- The connection whose service wrote text of a task or an event, also in the
-- series or the task that an event comes from. Text from elsewhere, such as a
-- calendar feed, which is no connection, answers the nil uuid; text written
-- here, null.
CREATE FUNCTION outside_text_from(account uuid, record uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT t.outside_from FROM tasks t WHERE t.id = record AND t.account_id = account
  UNION ALL
  SELECT COALESCE(e.outside_from, s.outside_from, t.outside_from,
    CASE WHEN e.source <> 'aquamarine' THEN '00000000-0000-0000-0000-000000000000'::uuid END)
  FROM calendar_events e
  LEFT JOIN calendar_events s ON s.id = e.series_id
  LEFT JOIN tasks t ON t.id = e.task_id
  WHERE e.id = record AND e.account_id = account
  LIMIT 1
$$;

-- An event that leaves its series or its task keeps what it had from there.
CREATE FUNCTION keep_outside_on_leaving() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.outside_from := outside_text_from(OLD.account_id, OLD.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER keep_outside_on_leaving BEFORE UPDATE ON calendar_events
  FOR EACH ROW WHEN (NEW.outside_from IS NULL
    AND ((OLD.series_id IS NOT NULL AND NEW.series_id IS DISTINCT FROM OLD.series_id)
      OR (OLD.task_id IS NOT NULL AND NEW.task_id IS DISTINCT FROM OLD.task_id)))
  EXECUTE FUNCTION keep_outside_on_leaving();

-- What `outside_text_from` answered for a record when it was deleted, so that
-- Undo, which makes it again under a new id, keeps it. Kept as long as
-- `changes`.
CREATE TABLE deleted_outside (
  record_id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  outside_from uuid NOT NULL,
  created_at timestamp NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);
CREATE INDEX index_deleted_outside_on_account_id ON deleted_outside (account_id);
CREATE INDEX index_deleted_outside_on_created_at ON deleted_outside (created_at);

-- The join leaves out a record that goes with its whole workspace.
CREATE FUNCTION keep_deleted_outside() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO deleted_outside (record_id, account_id, outside_from)
  SELECT OLD.id, a.id, o.outside_from
  FROM accounts a, outside_text_from(OLD.account_id, OLD.id) AS o (outside_from)
  WHERE a.id = OLD.account_id AND o.outside_from IS NOT NULL
  ON CONFLICT (record_id) DO UPDATE
    SET outside_from = excluded.outside_from, created_at = excluded.created_at;
  RETURN OLD;
END;
$$;

CREATE TRIGGER keep_deleted_outside BEFORE DELETE ON tasks
  FOR EACH ROW EXECUTE FUNCTION keep_deleted_outside();
-- A feed's events come back with its next fetch, not with Undo.
CREATE TRIGGER keep_deleted_outside BEFORE DELETE ON calendar_events
  FOR EACH ROW WHEN (OLD.feed_id IS NULL) EXECUTE FUNCTION keep_deleted_outside();
