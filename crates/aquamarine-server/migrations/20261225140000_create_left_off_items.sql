-- What an AI run read and chose not to propose, for its member to add later.
-- `data` is `{title, name}`. Where notes are end-to-end encrypted it is null
-- and the member's device seals it into `ciphertext` under the pages key.
-- `fingerprint` tells a later run's same item: a keyed hash of a plain title,
-- and the id of a sealed one, which only the device can compare.
CREATE TABLE left_off_items (
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ai_run_id uuid NOT NULL,
    reason character varying NOT NULL,
    data jsonb,
    ciphertext text,
    key_version integer,
    fingerprint bytea NOT NULL,
    -- The task, event or note it comes from, or the link or thread id of an
    -- item of a connected service, with the services that told of it.
    source_type character varying,
    source_id uuid,
    service_item character varying,
    services text[] DEFAULT '{}' NOT NULL,
    -- The keys of that item, as `ai_run_sources.key` has them: every link to
    -- it, and a mail about it, give the same one.
    service_keys bytea[] DEFAULT '{}' NOT NULL,
    -- The connections and tool servers it was read from: those of its item,
    -- or all that the run had read when it names none.
    read_from uuid[] DEFAULT '{}' NOT NULL,
    -- The record the reason refers to.
    record_type character varying,
    record_id uuid,
    -- The change that added it, until its Undo.
    ai_action_id uuid,
    added_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT left_off_items_pkey PRIMARY KEY (id),
    CONSTRAINT left_off_items_reason CHECK (reason IN ('unsure', 'other_person', 'done', 'duplicate')),
    CONSTRAINT left_off_items_plain_or_sealed CHECK ((data IS NULL) <> (ciphertext IS NULL)),
    CONSTRAINT left_off_items_fingerprint_key UNIQUE (account_id, user_id, fingerprint),
    CONSTRAINT fk_left_off_items_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT fk_left_off_items_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_left_off_items_run FOREIGN KEY (ai_run_id) REFERENCES ai_runs(id) ON DELETE CASCADE,
    CONSTRAINT fk_left_off_items_action FOREIGN KEY (ai_action_id) REFERENCES ai_actions(id) ON DELETE SET NULL
);
CREATE INDEX index_left_off_items_on_user_id ON left_off_items (user_id);
CREATE INDEX index_left_off_items_on_ai_run_id ON left_off_items (ai_run_id);
CREATE INDEX index_left_off_items_on_ai_action_id ON left_off_items (ai_action_id);
CREATE INDEX index_left_off_items_on_created_at ON left_off_items (created_at);

-- The member, not the run, made this change, from an item the run left off.
ALTER TABLE ai_actions ADD COLUMN left_off boolean NOT NULL DEFAULT false;
