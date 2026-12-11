-- Earlier text of a page, kept when the page is edited after a pause.
-- `title` and `body` are plain like the page's own columns were; a page
-- whose text was sealed keeps its `ciphertext`, bound to the page's id.
CREATE TABLE page_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    page_id uuid NOT NULL,
    title character varying DEFAULT ''::character varying NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    ciphertext text,
    key_version integer,
    -- When the page last held this text; `created_at` is when it was replaced.
    saved_at timestamp(6) without time zone NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT page_versions_pkey PRIMARY KEY (id),
    CONSTRAINT page_versions_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT page_versions_page_id_fkey FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
);
CREATE INDEX index_page_versions_on_page_id_and_created_at ON page_versions (page_id, created_at);
CREATE INDEX index_page_versions_on_account_id ON page_versions (account_id);
