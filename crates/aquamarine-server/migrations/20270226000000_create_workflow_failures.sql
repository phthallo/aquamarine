-- The calls of a workflow's runs that failed, for its next run to be told of.
-- `error` is a sentence of the app's own, never text from outside or a call's
-- arguments, and none where the app knows no more. `passing`: the same call
-- may work later, so it is told only once it failed in two runs. `times`: in
-- how many runs in a row it failed.
CREATE TABLE workflow_failures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workflow_id uuid NOT NULL,
    user_id uuid NOT NULL,
    tool character varying NOT NULL,
    server_id uuid,
    record_type character varying,
    record_id uuid,
    error character varying,
    passing boolean NOT NULL,
    times integer DEFAULT 1 NOT NULL,
    failed_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT workflow_failures_pkey PRIMARY KEY (id),
    CONSTRAINT workflow_failures_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
    CONSTRAINT workflow_failures_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT workflow_failures_server_id_fkey FOREIGN KEY (server_id) REFERENCES remote_mcp_servers(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX index_workflow_failures_on_call ON workflow_failures (workflow_id, user_id, tool, record_id) NULLS NOT DISTINCT;
CREATE INDEX index_workflow_failures_on_record_id ON workflow_failures (record_id) WHERE record_id IS NOT NULL;
CREATE INDEX index_workflow_failures_on_server_id ON workflow_failures (server_id) WHERE server_id IS NOT NULL;
CREATE INDEX index_workflow_failures_on_user_id ON workflow_failures (user_id);
CREATE INDEX index_workflow_failures_on_failed_at ON workflow_failures (failed_at);

-- When the steps or instructions last changed: a run from before that leaves
-- no failures.
ALTER TABLE workflows ADD COLUMN redefined_at timestamp(6) without time zone;

CREATE FUNCTION forget_failures_of_redefined() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM workflow_failures WHERE workflow_id = NEW.id;
  NEW.redefined_at := clock_timestamp() AT TIME ZONE 'UTC';
  RETURN NEW;
END
$$;
CREATE TRIGGER forget_failures_of_redefined
  BEFORE UPDATE OF instructions, tool, tool_arguments, steps ON workflows
  FOR EACH ROW WHEN ((OLD.instructions, OLD.tool, OLD.tool_arguments, OLD.steps)
    IS DISTINCT FROM (NEW.instructions, NEW.tool, NEW.tool_arguments, NEW.steps))
  EXECUTE FUNCTION forget_failures_of_redefined();

CREATE FUNCTION forget_failures_of_deleted() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM workflow_failures WHERE record_id IN (SELECT id FROM gone);
  RETURN NULL;
END
$$;
CREATE TRIGGER forget_failures_of_deleted AFTER DELETE ON tasks
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_failures_of_deleted();
CREATE TRIGGER forget_failures_of_deleted AFTER DELETE ON calendar_events
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_failures_of_deleted();
CREATE TRIGGER forget_failures_of_deleted AFTER DELETE ON pages
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_failures_of_deleted();
CREATE TRIGGER forget_failures_of_deleted AFTER DELETE ON projects
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_failures_of_deleted();
CREATE TRIGGER forget_failures_of_deleted AFTER DELETE ON routines
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_failures_of_deleted();
CREATE TRIGGER forget_failures_of_deleted AFTER DELETE ON extension_records
  REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION forget_failures_of_deleted();
