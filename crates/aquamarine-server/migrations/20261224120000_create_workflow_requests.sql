-- A run of a workflow that its owner asked for and that has not started: it
-- waits for one of their devices, for the server, or for the run before it to
-- end. Apart from the workflow's starts, so that a request never moves or
-- clears its next scheduled time. Deleted when the run is made.
CREATE TABLE workflow_requests (
    -- The id the run gets, which the client that asked picked.
    run_id uuid PRIMARY KEY,
    workflow_id uuid NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
    asked_at timestamp(6) without time zone NOT NULL,
    -- The run starts before this time or never by itself.
    start_by timestamp(6) without time zone NOT NULL,
    -- The session of the device that took it, and until when.
    claimed_by uuid,
    claimed_until timestamp(6) without time zone,
    -- When the server last found that only a device can do the run. Those it
    -- can start come first.
    left_at timestamp(6) without time zone,
    -- Starts by the server in a row that ended in an error.
    failures integer NOT NULL DEFAULT 0
);
-- A workflow asked for again before it starts runs once.
CREATE UNIQUE INDEX index_workflow_requests_on_workflow_id
    ON workflow_requests (workflow_id);
