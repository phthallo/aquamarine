-- For the job that empties old text each minute, which now also covers mail
-- drafts. The list is the one `catalog::send_tools_sql` writes.
DROP INDEX index_ai_actions_on_updated_at_when_message;
CREATE INDEX index_ai_actions_on_updated_at_when_message ON ai_actions (updated_at)
    WHERE split_part(tool, '__', 2) IN ('slack_send_message', 'gmail_create_draft')
    AND arguments <> '{}'::jsonb;
