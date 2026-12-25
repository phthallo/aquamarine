-- Activity asks for each change an AI or MCP client made whether an action
-- applied or undone at that moment covers it (`activity::list`).
CREATE INDEX index_ai_actions_on_account_id_and_applied_at ON ai_actions (account_id, applied_at)
  WHERE applied_at IS NOT NULL;
CREATE INDEX index_ai_actions_on_account_id_and_undone_at ON ai_actions (account_id, updated_at)
  WHERE status = 'undone';
