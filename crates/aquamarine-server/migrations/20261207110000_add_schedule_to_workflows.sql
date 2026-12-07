ALTER TABLE workflows
    ADD COLUMN days text,
    ADD COLUMN run_at time,
    ADD COLUMN every_hours integer,
    ADD COLUMN next_run_at timestamp(6) without time zone;
CREATE INDEX index_workflows_on_next_run_at ON workflows (next_run_at) WHERE enabled;
