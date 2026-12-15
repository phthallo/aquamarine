-- The member a task is for. Removing a member from a workspace clears it in
-- code (members::remove), so the change reaches other devices; deleting the
-- user clears it here.
ALTER TABLE tasks ADD COLUMN assignee_id uuid;
ALTER TABLE tasks ADD CONSTRAINT fk_tasks_assignee FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX index_tasks_on_account_id_and_assignee_id ON tasks (account_id, assignee_id);
