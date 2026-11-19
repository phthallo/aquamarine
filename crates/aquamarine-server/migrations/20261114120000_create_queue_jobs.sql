-- The background job queue that replaces Solid Queue. A job row lives until
-- it succeeds (deleted) or runs out of attempts (failed_at set).
CREATE TABLE queue_jobs (
    id bigserial PRIMARY KEY,
    kind character varying NOT NULL,
    args jsonb DEFAULT '{}'::jsonb NOT NULL,
    run_at timestamp(6) without time zone NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 1 NOT NULL,
    claimed_by uuid,
    claimed_at timestamp(6) without time zone,
    heartbeat_at timestamp(6) without time zone,
    failed_at timestamp(6) without time zone,
    last_error character varying,
    created_at timestamp(6) without time zone NOT NULL
);

CREATE INDEX index_queue_jobs_ready ON queue_jobs (run_at, id)
    WHERE claimed_at IS NULL AND failed_at IS NULL;
CREATE INDEX index_queue_jobs_claimed ON queue_jobs (heartbeat_at)
    WHERE claimed_at IS NOT NULL;

-- One row per recurring task and slot, so two server processes enqueue a
-- slot once (Solid Queue's recurring_executions).
CREATE TABLE queue_recurring_runs (
    task character varying NOT NULL,
    run_at timestamp(6) without time zone NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    PRIMARY KEY (task, run_at)
);
