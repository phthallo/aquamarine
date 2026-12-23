-- Whether a review's changes waited when it was last counted, so that a recount
-- logs the notification when that changes and its words don't. The recount
-- below sets it on the stored ones.
ALTER TABLE notifications ADD COLUMN waits boolean NOT NULL DEFAULT false;

-- The count of a review notification leaves out the offer to put its workflow
-- on Auto. The recount that 20261224090000 queued may have run before the
-- server did so, and nothing else recounts a workflow until one of its changes
-- is decided. As there, the job waits until the server before this one has
-- stopped.
INSERT INTO queue_jobs (kind, args, run_at, max_attempts, created_at)
VALUES ('WorkflowNoticesJob', '{}', now() AT TIME ZONE 'UTC' + interval '10 minutes', 3,
  now() AT TIME ZONE 'UTC');
