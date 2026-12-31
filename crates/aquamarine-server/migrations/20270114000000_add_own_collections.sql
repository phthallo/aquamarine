-- Collections made without an extension's code are installs whose id starts
-- with "own-" (routes/collections.rs). `made_by` is the member who made one.
ALTER TABLE extension_installs ADD COLUMN made_by uuid;

-- An own collection that a member deleted, kept so that Undo can put it back.
-- Its records stay in extension_records.
CREATE TABLE removed_collections (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts(id),
    extension_id character varying NOT NULL,
    name character varying NOT NULL,
    declaration jsonb NOT NULL,
    encrypted_collections jsonb NOT NULL,
    made_by uuid,
    removed_by uuid NOT NULL,
    removed_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX index_removed_collections_on_extension_id
    ON removed_collections (account_id, extension_id);
CREATE INDEX index_removed_collections_on_removed_at ON removed_collections (removed_at);
