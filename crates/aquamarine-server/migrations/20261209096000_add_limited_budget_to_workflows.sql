-- Changes the owner's own full sessions and the server make are read on
-- `last_change_id`, everyone else's on `last_client_change_id`, so that a
-- client's changes waiting for the limited daily budget hold back only
-- themselves.
ALTER TABLE workflows
    ADD COLUMN last_client_change_id bigint,
    ADD COLUMN limited_limit_notified_at timestamp(6) without time zone;
UPDATE workflows SET last_client_change_id = last_change_id;
