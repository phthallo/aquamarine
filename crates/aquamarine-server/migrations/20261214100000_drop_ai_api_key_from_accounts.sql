-- Search answers run on each member's own model and key, so the workspace
-- key moves to the workspace's owner as an Anthropic model of their own,
-- and their Search answers use it. Both columns are sealed with the same
-- at-rest key and no per-column context, so the stored text copies as is.
-- An owner who already has an Anthropic model keeps theirs. An owner of
-- several workspaces with keys gets the oldest workspace's key.

CREATE TEMPORARY TABLE moved_ask_keys ON COMMIT DROP AS
SELECT DISTINCT ON (m.user_id)
    gen_random_uuid() AS provider_id,
    m.user_id,
    COALESCE(NULLIF(a.preferences->>'ai_model', ''), 'claude-opus-5-5') AS model,
    a.ai_api_key
FROM accounts a
JOIN memberships m ON m.account_id = a.id AND m.role = 2
WHERE COALESCE(a.ai_api_key, '') <> ''
  AND NOT EXISTS (
      SELECT 1 FROM ai_providers p WHERE p.user_id = m.user_id AND p.kind = 'anthropic'
  )
ORDER BY m.user_id, a.created_at, a.id;

INSERT INTO ai_providers (id, user_id, name, kind, model, api_key, created_at, updated_at)
SELECT provider_id, user_id, 'Anthropic', 'anthropic', model, ai_api_key, now(), now()
FROM moved_ask_keys;

UPDATE memberships m
SET preferences = m.preferences || jsonb_build_object('ask_model', k.provider_id::text)
FROM moved_ask_keys k, accounts a
WHERE m.user_id = k.user_id
  AND m.role = 2
  AND a.id = m.account_id
  AND COALESCE(a.ai_api_key, '') <> '';

ALTER TABLE accounts DROP COLUMN ai_api_key;
UPDATE accounts SET preferences = preferences - 'ai_enabled' - 'ai_model';
