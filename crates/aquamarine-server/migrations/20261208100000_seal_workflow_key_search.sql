-- `search_seal` (an HMAC of the web search's kind, address and API key, or
-- empty without web search) binds a copy to the search it was given with,
-- and the provider's seal now also covers its kind and model, so copies
-- given before match neither: they are deleted. Nothing reads
-- `granted_by_session_id`.
DELETE FROM workflow_keys;

ALTER TABLE workflow_keys
    DROP COLUMN granted_by_session_id,
    ADD COLUMN search_seal text NOT NULL;
