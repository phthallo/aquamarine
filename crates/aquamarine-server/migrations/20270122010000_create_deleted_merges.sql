-- What Undo of a delete needs of an extension record that others were merged
-- into (src/routes/identity/deleted.rs), for a day. `kept_id` is the record that
-- was deleted. A row of `kind` 'kept' stands for that record, and has in
-- `files` those of the group; the others are rows of `extension_records`,
-- `record_merges`, `record_pairs`, `taggings` and `ink`. `stored` is the row
-- without its text, and the text is in `data`, encrypted at rest, or in
-- `ciphertext`, as the device sealed it.
CREATE TABLE deleted_merges (
    account_id uuid NOT NULL,
    kept_id uuid NOT NULL,
    kind text NOT NULL,
    id uuid NOT NULL,
    extension_id character varying NOT NULL,
    collection character varying NOT NULL,
    stored jsonb NOT NULL,
    data text,
    ciphertext text,
    key_version integer,
    files uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT deleted_merges_pkey PRIMARY KEY (account_id, kept_id, kind, id),
    CONSTRAINT deleted_merges_kind CHECK (kind IN ('kept', 'record', 'merge', 'pair', 'tagging', 'ink')),
    CONSTRAINT fk_deleted_merges_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE INDEX index_deleted_merges_on_created_at ON deleted_merges (created_at);
