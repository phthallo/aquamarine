-- A browser task: one AI run whose steps the browser extension carries out.
-- `state` holds what only the server's own code reads (`browser::State`).
CREATE TABLE browser_tasks (
    run_id uuid PRIMARY KEY REFERENCES ai_runs (id) ON DELETE CASCADE,
    phase text DEFAULT 'planning' NOT NULL,
    -- The extension's sign-in that started the task: one browser.
    session_id uuid,
    key_digest text,
    start_expires_at timestamp(6) without time zone,
    -- The open event stream, and when it was last known to be open.
    stream_id uuid,
    stream_seen_at timestamp(6) without time zone,
    -- The number of the last event written.
    events bigint DEFAULT 0 NOT NULL,
    state jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT browser_tasks_phase CHECK (phase IN ('planning', 'ready', 'active', 'ended'))
);

CREATE UNIQUE INDEX index_browser_tasks_on_active_session ON browser_tasks (session_id) WHERE phase = 'active';
CREATE INDEX index_browser_tasks_on_open ON browser_tasks (run_id) WHERE phase <> 'ended';

-- Events the Task tab has yet to act on. All rows below go when the task ends.
CREATE TABLE browser_task_events (
    run_id uuid NOT NULL REFERENCES browser_tasks (run_id) ON DELETE CASCADE,
    seq bigint NOT NULL,
    name text NOT NULL,
    data jsonb NOT NULL,
    PRIMARY KEY (run_id, seq)
);

-- Messages already taken, so that one sent again changes nothing.
CREATE TABLE browser_task_messages (
    run_id uuid NOT NULL REFERENCES browser_tasks (run_id) ON DELETE CASCADE,
    id uuid NOT NULL,
    PRIMARY KEY (run_id, id)
);

-- The pages the task read, which every figure in its results is checked against.
CREATE TABLE browser_task_reads (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    run_id uuid NOT NULL REFERENCES browser_tasks (run_id) ON DELETE CASCADE,
    url text NOT NULL,
    text text NOT NULL,
    read_at timestamp(6) without time zone NOT NULL
);

CREATE INDEX index_browser_task_reads_on_run_id ON browser_task_reads (run_id);
