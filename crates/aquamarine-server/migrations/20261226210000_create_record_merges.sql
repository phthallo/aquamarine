-- Two records that are one person, organisation, place or project
-- (src/routes/identity.rs). While `undone_at` is null, `from_id` is hidden and
-- `into_id` is the record that is kept. `data`, encrypted at rest, has what
-- Undo needs: the value before of each field that the merge changed and a hash
-- of the value after. `task_ids` are the tasks that moved with a project, and
-- `left_fields` what Undo left as it was.
CREATE TABLE record_merges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    record_type character varying NOT NULL,
    from_id uuid NOT NULL,
    into_id uuid NOT NULL,
    data text,
    task_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    left_fields character varying[] DEFAULT '{}'::character varying[] NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    undone_at timestamp(6) without time zone,
    CONSTRAINT record_merges_pkey PRIMARY KEY (id),
    CONSTRAINT fk_record_merges_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX index_record_merges_on_hidden ON record_merges (account_id, record_type, from_id) WHERE undone_at IS NULL;
CREATE INDEX index_record_merges_on_into_id ON record_merges (account_id, record_type, into_id);

-- Two records that a member said are not the same, the lower id first.
CREATE TABLE record_pairs (
    account_id uuid NOT NULL,
    record_type character varying NOT NULL,
    low_id uuid NOT NULL,
    high_id uuid NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT record_pairs_pkey PRIMARY KEY (account_id, record_type, low_id, high_id),
    CONSTRAINT fk_record_pairs_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
