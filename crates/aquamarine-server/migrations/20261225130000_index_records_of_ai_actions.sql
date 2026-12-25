-- The marks of one record (`marks::index`): the actions that change it, and
-- the tasks offered from a line of the note. A model writes the ids, so only
-- the length of a real one is kept: a longer key could fail the insert.
CREATE INDEX index_ai_actions_on_target ON ai_actions
  (account_id, user_id, left(lower(arguments ->> 'id'), 36))
  WHERE status IN ('applied', 'proposed');
CREATE INDEX index_ai_actions_on_task_source ON ai_actions
  (account_id, user_id, left(arguments ->> 'page_id', 36))
  WHERE status = 'proposed' AND tool = 'tasks_create';
