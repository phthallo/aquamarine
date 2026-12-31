-- A client picks its records' ids, so two workspaces can each delete a record
-- with one id. Neither may replace what is kept for the other.
ALTER TABLE deleted_items DROP CONSTRAINT deleted_items_pkey;
ALTER TABLE deleted_items ADD CONSTRAINT deleted_items_pkey PRIMARY KEY (account_id, id);
