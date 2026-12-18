-- Earlier bytes of an attachment, kept when a new version of the file is
-- uploaded under the same id and name (routes/attachments.rs). The row
-- holds what the attachment's own row held for those bytes: type, size,
-- hash and, sealed, the ciphertext with the name, type and file key under
-- the pages key. `saved_at` is when the bytes became the file's,
-- `created_at` when a newer version replaced them. The bytes stay in the
-- file store under `<account_id>/<sha256>` and count against the quota.
CREATE TABLE attachment_versions (
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    attachment_id uuid NOT NULL,
    content_type text NOT NULL,
    size bigint NOT NULL,
    sha256 text NOT NULL,
    sealed boolean NOT NULL,
    key_version integer,
    ciphertext text,
    created_by uuid,
    saved_at timestamp(6) without time zone NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT attachment_versions_pkey PRIMARY KEY (id),
    CONSTRAINT attachment_versions_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT attachment_versions_attachment_id_fkey FOREIGN KEY (attachment_id) REFERENCES attachments(id) ON DELETE CASCADE,
    CONSTRAINT attachment_versions_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT attachment_versions_sealed_check CHECK (
        (sealed AND ciphertext IS NOT NULL AND key_version IS NOT NULL)
        OR (NOT sealed AND ciphertext IS NULL AND key_version IS NULL)
    )
);
CREATE INDEX index_attachment_versions_on_attachment_id_and_created_at
    ON attachment_versions (attachment_id, created_at DESC);
CREATE INDEX index_attachment_versions_on_account_id_and_sha256
    ON attachment_versions (account_id, sha256);

-- When the attachment's bytes were last replaced by a new version, or by
-- an earlier one restored; null while they are the ones first uploaded.
-- `created_by` is then whoever uploaded the current bytes.
ALTER TABLE attachments ADD COLUMN replaced_at timestamp(6) without time zone;
