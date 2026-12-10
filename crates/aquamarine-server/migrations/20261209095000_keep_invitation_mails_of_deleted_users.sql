-- A deleted account's mails still count towards the workspace's hourly
-- limit; the session cleanup job deletes rows older than a day.
ALTER TABLE invitation_mails ALTER COLUMN sent_by DROP NOT NULL;
ALTER TABLE invitation_mails DROP CONSTRAINT invitation_mails_sent_by_fkey;
ALTER TABLE invitation_mails ADD CONSTRAINT invitation_mails_sent_by_fkey
    FOREIGN KEY (sent_by) REFERENCES users (id) ON DELETE SET NULL;
