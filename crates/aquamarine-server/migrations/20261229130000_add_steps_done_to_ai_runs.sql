-- The outputs of a workflow run's finished steps and the ids of the changes
-- they made, for its retry to go on from. NULL once nothing needs them.
ALTER TABLE ai_runs ADD COLUMN steps_done jsonb;
