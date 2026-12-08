-- A change a workflow run made from a note or record its device decrypted
-- and sent: `page_updated_at` is then that record's updated_at as the device
-- read it, and accepting the change after the record changed is refused.
ALTER TABLE ai_actions ADD COLUMN read_on_device boolean NOT NULL DEFAULT false;
