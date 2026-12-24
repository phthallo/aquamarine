-- Named versions of a page. `named_at` is set on a named version, which is
-- kept until its name is removed. An end-to-end encrypted workspace seals
-- the name in `name_ciphertext` under the version's key, bound to the
-- version's id; the text stays bound to the page's id.
ALTER TABLE page_versions
    ADD COLUMN name character varying,
    ADD COLUMN name_ciphertext text,
    ADD COLUMN named_at timestamp(6) without time zone,
    ADD CONSTRAINT page_versions_name_check
        CHECK ((named_at IS NULL) = (name IS NULL AND name_ciphertext IS NULL));
