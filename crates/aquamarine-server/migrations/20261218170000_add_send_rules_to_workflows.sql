-- A workflow's own "After reading outside text, sending out" and "After
-- reading encrypted notes, sending out" (`after_outside`, `after_sealed`:
-- ask, allow or block). A key left out follows the member's setting.
ALTER TABLE workflows ADD COLUMN send_rules jsonb NOT NULL DEFAULT '{}'::jsonb;
