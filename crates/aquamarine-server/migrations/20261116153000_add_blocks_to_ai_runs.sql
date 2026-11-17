-- The record lists and follow-up buttons the model asked to show with its
-- reply (show_records, suggest_actions).
ALTER TABLE ai_runs ADD COLUMN blocks jsonb DEFAULT '[]'::jsonb NOT NULL;
