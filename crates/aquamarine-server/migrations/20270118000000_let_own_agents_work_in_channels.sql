-- A member's own agent, a `users` row with `is_agent`, as a channel's orchestrator
-- and as the agent that is given or checks a task (src/routes/channels/own.rs).
-- Where one of these is set, the member beside it (`user_id`, `by_user`,
-- `checker_user`, `first_user`) is its owner, and the app beside it is only its name
-- at that time. No foreign keys: the name of an agent that is gone is still shown.
-- `task_claims.holder_id` and `channel_messages.author_id` are the agent itself.
-- `sign_in_id` of a brief and a question is the agent's id too.
-- A member's `default_orchestrator` has the same `agent_id`.
ALTER TABLE channel_orchestrators ADD COLUMN agent_id uuid;
ALTER TABLE task_briefs
  ADD COLUMN by_agent uuid,
  ADD COLUMN to_agent uuid,
  ADD COLUMN checker_agent uuid;
ALTER TABLE task_checks ADD COLUMN checker_agent uuid;
ALTER TABLE channel_questions ADD COLUMN first_agent uuid;
CREATE INDEX index_task_briefs_on_to_agent ON task_briefs (to_agent)
  WHERE to_agent IS NOT NULL AND state <> 'ended';
CREATE INDEX index_task_checks_on_checker_agent ON task_checks (checker_agent)
  WHERE checker_agent IS NOT NULL AND ended_at IS NULL;
