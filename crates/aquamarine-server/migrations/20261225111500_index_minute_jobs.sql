-- The jobs that run each minute look for a workflow run left running
-- (`runs::fail_stale`), an old try (`workflow_tries::forget_old`) and a
-- focus session to extend (`focus::extend_due`), none of which many rows are.
CREATE INDEX index_ai_runs_on_running_workflow ON ai_runs (workflow_id)
  WHERE status = 'running';
CREATE INDEX index_ai_runs_on_replay ON ai_runs (created_at)
  WHERE context ? 'replay';
CREATE INDEX index_focus_sessions_on_auto_extend ON focus_sessions (started_at)
  WHERE ended_at IS NULL AND auto_extend;
