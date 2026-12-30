-- The strongest lock that each change below needs, `pages` first as in
-- create_facts. A server that saves a record between them would deadlock with
-- this.
LOCK TABLE pages, tasks, calendar_events, projects, extension_records IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE suggestion_decisions IN ACCESS EXCLUSIVE MODE;

-- What a member refused of any proposal, and the rules they made of it
-- (`routes/ai/corrections.rs`), beside what they did with a note's
-- suggestions. `page_id` is null for one about no note. `action_id`: the change
-- it was made on, which can be gone. `record_id`: the record that `data` says
-- it is about, where the server can read that.
ALTER TABLE suggestion_decisions
  ALTER COLUMN page_id DROP NOT NULL,
  ADD COLUMN action_id uuid,
  ADD COLUMN record_id uuid;

-- 'change': values of a record, or a call of a service. 'edited': a value that
-- the member changed on a card they have not accepted yet. 'asked': a rule that
-- they were asked about and that doesn't hold.
ALTER TABLE suggestion_decisions DROP CONSTRAINT suggestion_decisions_kind;
ALTER TABLE suggestion_decisions ADD CONSTRAINT suggestion_decisions_kind
    CHECK (kind IN ('link', 'task', 'event', 'note', 'person', 'check', 'value', 'file', 'change'));
ALTER TABLE suggestion_decisions DROP CONSTRAINT suggestion_decisions_decision;
ALTER TABLE suggestion_decisions ADD CONSTRAINT suggestion_decisions_decision
    CHECK (decision IN ('accepted', 'dismissed', 'auto', 'kept', 'undone', 'confirmed', 'typed', 'edited', 'asked'));

UPDATE suggestion_decisions SET record_id = substring(data #>> '{about,record}'
    from '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')::uuid
  WHERE data #>> '{about,record}' IS NOT NULL;

CREATE INDEX index_suggestion_decisions_on_record_id ON suggestion_decisions (record_id)
  WHERE record_id IS NOT NULL;
CREATE INDEX index_suggestion_decisions_on_action_id ON suggestion_decisions (action_id)
  WHERE action_id IS NOT NULL;

-- What was refused about a record goes with it, whatever deletes it.
CREATE FUNCTION forget_decisions_about() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM suggestion_decisions WHERE record_id IN (SELECT id FROM gone);
  RETURN NULL;
END
$$;
CREATE TRIGGER forget_decisions_about AFTER DELETE ON pages
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_decisions_about();
CREATE TRIGGER forget_decisions_about AFTER DELETE ON tasks
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_decisions_about();
CREATE TRIGGER forget_decisions_about AFTER DELETE ON calendar_events
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_decisions_about();
CREATE TRIGGER forget_decisions_about AFTER DELETE ON projects
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_decisions_about();
CREATE TRIGGER forget_decisions_about AFTER DELETE ON extension_records
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_decisions_about();
