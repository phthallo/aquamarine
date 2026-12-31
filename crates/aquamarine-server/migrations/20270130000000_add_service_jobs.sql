-- What a connected service does for a member (src/routes/ai/service_jobs.rs).
-- `service_job` names the job that a workflow was set up for, such as
-- "gmail/trips". The two others mark a service whose page still asks which
-- jobs to turn on: the member's own connection, and for the workspace's the
-- member who made it. Connections from before this don't ask.
ALTER TABLE workflows ADD COLUMN service_job character varying;
CREATE UNIQUE INDEX index_workflows_on_service_job
  ON workflows (account_id, user_id, service_job) WHERE service_job IS NOT NULL;
ALTER TABLE remote_mcp_servers ADD COLUMN offers_jobs boolean NOT NULL DEFAULT false;
ALTER TABLE connections
  ADD COLUMN offers_jobs_to uuid REFERENCES users (id) ON DELETE SET NULL;
