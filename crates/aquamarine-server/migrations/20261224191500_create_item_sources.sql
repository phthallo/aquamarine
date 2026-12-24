-- The items a run read in connected services, for the later calls of the same
-- conversation. `named` and `key` are keyed hashes of an item's id: a mail
-- from GitHub is named by its thread and has the issue's key too. `record_id`
-- is the workspace's own copy of a synced item.
CREATE TABLE ai_run_sources (
    ai_run_id uuid NOT NULL,
    named bytea NOT NULL,
    key bytea NOT NULL,
    service character varying NOT NULL,
    reporter character varying NOT NULL,
    activity_at timestamp(6) without time zone,
    read_at timestamp(6) without time zone NOT NULL,
    record_type character varying,
    record_id uuid,
    CONSTRAINT ai_run_sources_pkey PRIMARY KEY (ai_run_id, named, key, reporter)
);
ALTER TABLE ai_run_sources ADD CONSTRAINT fk_ai_run_sources_run FOREIGN KEY (ai_run_id) REFERENCES ai_runs(id) ON DELETE CASCADE;

-- What a member already has about an item, one row for each kind of change
-- (`task`, `notice` and so on). `seen` holds the newest activity that each
-- service reported, and `item` tells the items of one change apart.
-- `record_id` is what the change made: it outlives the change, which goes
-- with its run.
CREATE TABLE handled_items (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    key bytea NOT NULL,
    kind character varying NOT NULL,
    service character varying NOT NULL,
    seen jsonb NOT NULL,
    ai_action_id uuid,
    item integer NOT NULL,
    record_id uuid,
    expires_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT handled_items_pkey PRIMARY KEY (account_id, user_id, key, kind)
);
ALTER TABLE handled_items ADD CONSTRAINT fk_handled_items_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE handled_items ADD CONSTRAINT fk_handled_items_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE handled_items ADD CONSTRAINT fk_handled_items_action FOREIGN KEY (ai_action_id) REFERENCES ai_actions(id) ON DELETE SET NULL;
CREATE INDEX index_handled_items_on_ai_action_id ON handled_items (ai_action_id);
CREATE INDEX index_handled_items_on_expires_at ON handled_items (expires_at);
