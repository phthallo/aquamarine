-- A copy's AAD now also binds the provider's host, the search host and
-- whether web search is allowed, so copies wrapped before cannot open: they
-- are deleted. `definition_digest` becomes an HMAC keyed from the server's
-- primary key. `provider_id` and `provider_seal` (an HMAC of the provider's
-- id, address and API key) bind the copy to the provider it was given for.
DELETE FROM workflow_keys;

ALTER TABLE workflow_keys
    ADD COLUMN search_host text NOT NULL DEFAULT '',
    ADD COLUMN provider_id uuid NOT NULL,
    ADD COLUMN provider_seal text NOT NULL;

-- A change of a keyed run that waits for the member even where the app
-- would apply it without asking: a write to a note that is published.
ALTER TABLE ai_actions ADD COLUMN waits_for_member boolean NOT NULL DEFAULT false;
