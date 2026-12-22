-- Set while a message to another person is being sent, and kept when the
-- service never confirmed it, so that no second press sends it again.
ALTER TABLE ai_actions ADD COLUMN send_started_at timestamp(6);
-- The run called a tool of a connected service, so its transcript is
-- emptied after 30 days.
ALTER TABLE ai_runs ADD COLUMN read_service boolean NOT NULL DEFAULT false;
-- Both for the job that empties old text each minute.
CREATE INDEX index_ai_actions_on_updated_at_when_message ON ai_actions (updated_at)
    WHERE split_part(tool, '__', 2) = 'slack_send_message' AND arguments <> '{}'::jsonb;
CREATE INDEX index_ai_runs_on_created_at_when_read_service ON ai_runs (created_at)
    WHERE read_service AND transcript <> '[]'::jsonb;
