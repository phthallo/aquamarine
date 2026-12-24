-- Why a run failed: names, codes and ids only, never text of the request or
-- of the provider's answer. Null for a run that failed before this column
-- existed.
ALTER TABLE ai_runs ADD COLUMN failure jsonb;

-- Finds every retry of a failed run.
CREATE INDEX index_ai_runs_on_retry_of ON ai_runs ((context ->> 'retry_of')) WHERE context ? 'retry_of';
