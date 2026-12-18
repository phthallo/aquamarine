-- An agent: a user with no identity, so nothing can sign in as it, hold a
-- token for it or give it a key. It belongs to the one workspace in
-- `account_id` without a membership, so lists of members leave it out
-- unless they ask for agents. `owner_id` is the member who made it and
-- whose workflows act for it; `ai_provider_id` is one of the owner's
-- models, picked for the agent.
ALTER TABLE users
    ADD COLUMN is_agent boolean DEFAULT false NOT NULL,
    ADD COLUMN owner_id uuid,
    ADD COLUMN account_id uuid,
    ADD COLUMN ai_provider_id uuid,
    ADD COLUMN memory_page_id uuid,
    ALTER COLUMN identity_id DROP NOT NULL;
ALTER TABLE users ADD CONSTRAINT fk_users_memory_page FOREIGN KEY (memory_page_id) REFERENCES pages(id) ON DELETE SET NULL;
ALTER TABLE users ADD CONSTRAINT fk_users_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE users ADD CONSTRAINT fk_users_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE users ADD CONSTRAINT fk_users_ai_provider FOREIGN KEY (ai_provider_id) REFERENCES ai_providers(id) ON DELETE SET NULL;
ALTER TABLE users ADD CONSTRAINT users_agent_shape CHECK (
    CASE WHEN is_agent
        THEN identity_id IS NULL AND owner_id IS NOT NULL AND account_id IS NOT NULL
        ELSE identity_id IS NOT NULL AND owner_id IS NULL AND account_id IS NULL AND ai_provider_id IS NULL
    END
);
CREATE UNIQUE INDEX index_users_on_agent_name ON users (account_id, lower(name)) WHERE is_agent;
CREATE INDEX index_users_on_owner_id ON users (owner_id) WHERE is_agent;

-- The agent a workflow acts for: its runs use the agent's model,
-- instructions and memory note, and stay the owner's runs.
ALTER TABLE workflows ADD COLUMN agent_id uuid;
ALTER TABLE workflows ADD CONSTRAINT fk_workflows_agent FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE CASCADE;
CREATE INDEX index_workflows_on_agent_id ON workflows (agent_id) WHERE agent_id IS NOT NULL;
