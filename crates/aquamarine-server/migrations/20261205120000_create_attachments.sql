-- Files added to notes. The bytes are in the file store under
-- `<account_id>/<sha256>`, shared by attachments with the same bytes.
-- `name` is what `![[name]]` finds, unique per workspace ignoring case. In a
-- workspace whose pages are end-to-end encrypted the device encrypts the
-- bytes, and seals the name, type and file key into `ciphertext` under the
-- pages key; `name` is null and `content_type` is
-- application/octet-stream.
CREATE TABLE attachments (
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    name text,
    content_type text NOT NULL,
    size bigint NOT NULL,
    sha256 text NOT NULL,
    sealed boolean DEFAULT false NOT NULL,
    key_version integer,
    ciphertext text,
    created_by uuid,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT attachments_pkey PRIMARY KEY (id),
    CONSTRAINT attachments_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT attachments_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT attachments_sealed_check CHECK (
        (sealed AND name IS NULL AND ciphertext IS NOT NULL AND key_version IS NOT NULL)
        OR (NOT sealed AND name IS NOT NULL AND ciphertext IS NULL AND key_version IS NULL)
    )
);
CREATE UNIQUE INDEX index_attachments_on_account_id_and_name
    ON attachments (account_id, lower(name)) WHERE name IS NOT NULL;
CREATE INDEX index_attachments_on_account_id_and_sha256
    ON attachments (account_id, sha256);
