-- How each recurring job has been doing (src/recurring_watch.rs). Holds times
-- and the kind of failure only, never an error's text. Times are Postgres's
-- clock in UTC, except last_failed_at, which is the queue's failed_at.
CREATE TABLE queue_recurring_tasks (
    job character varying PRIMARY KEY,
    first_seen_at timestamp(6) without time zone NOT NULL,
    last_succeeded_at timestamp(6) without time zone,
    last_failed_at timestamp(6) without time zone,
    -- error, timeout, panic or interrupted
    last_failure character varying,
    -- How long a server has run since the last success or first_seen_at,
    -- counted up to checked_at. Time with no server running is left out.
    seconds_without_success double precision DEFAULT 0 NOT NULL,
    checked_at timestamp(6) without time zone NOT NULL,
    -- Set once the operators were told, until it works again.
    stopped_at timestamp(6) without time zone
);
