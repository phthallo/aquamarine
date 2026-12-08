-- What a signed-in device reports it can do: runs_workflows, background,
-- platform (desktop, browser or runner).
ALTER TABLE sessions ADD COLUMN capabilities jsonb DEFAULT '{}'::jsonb NOT NULL;
