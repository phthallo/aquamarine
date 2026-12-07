-- Whether a keyed run may still search the web, and still save outside
-- encrypted collections without asking, after it has read encrypted data.
-- Both are in a copy's AAD and its definition digest, so copies wrapped
-- before cannot open: they are deleted.
DELETE FROM workflow_keys;

ALTER TABLE workflow_keys
    ADD COLUMN search_after_read boolean NOT NULL DEFAULT false,
    ADD COLUMN save_after_read boolean NOT NULL DEFAULT false;
