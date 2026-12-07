-- A copy of a collection key a workflow's owner gave the server, wrapped to
-- the server's holder key, so that the workflow's runs can read that
-- collection. The wrap's AAD binds the account, workflow, collection, key
-- version and expiry. `wrapped_key` and `ephemeral_public_key` are cleared
-- once the copy expires; the row stays so that it can be renewed.
CREATE TABLE workflow_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workflow_id uuid NOT NULL REFERENCES workflows (id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    extension_id character varying NOT NULL,
    collection character varying NOT NULL,
    key_version integer NOT NULL,
    ephemeral_public_key text,
    wrapped_key text,
    expires_at timestamp(0) without time zone NOT NULL,
    provider_host text NOT NULL,
    web_search boolean NOT NULL DEFAULT false,
    definition_digest text NOT NULL,
    granted_by_session_id uuid REFERENCES sessions (id) ON DELETE SET NULL,
    expiry_notified_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT workflow_keys_wrapped_together
        CHECK ((wrapped_key IS NULL) = (ephemeral_public_key IS NULL)),
    CONSTRAINT workflow_keys_one_per_collection UNIQUE (workflow_id, extension_id, collection)
);

CREATE INDEX index_workflow_keys_on_account_collection
    ON workflow_keys (account_id, extension_id, collection);
CREATE INDEX index_workflow_keys_on_user ON workflow_keys (user_id);
CREATE INDEX index_workflow_keys_on_expires_at ON workflow_keys (expires_at)
    WHERE wrapped_key IS NOT NULL;
