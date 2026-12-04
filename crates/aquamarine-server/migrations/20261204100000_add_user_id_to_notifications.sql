-- The member a notification is for; null for every member of the workspace.
ALTER TABLE notifications ADD COLUMN user_id uuid;
ALTER TABLE notifications ADD CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
