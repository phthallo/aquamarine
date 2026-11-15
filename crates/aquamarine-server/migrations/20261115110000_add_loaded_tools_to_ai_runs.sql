-- Names of other services' tools that find_tools loaded during the run; a
-- reply in the same conversation starts with them loaded.
ALTER TABLE ai_runs ADD COLUMN loaded_tools jsonb DEFAULT '[]'::jsonb NOT NULL;
