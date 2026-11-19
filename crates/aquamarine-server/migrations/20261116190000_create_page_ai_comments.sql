-- An answer to a question asked about words in a note, kept beside the note
-- until its person dismisses it. `data` is plain like a page's body; in a
-- workspace whose pages are end-to-end encrypted it is null and the device
-- seals it into `ciphertext` under the pages key.
CREATE TABLE page_ai_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    page_id uuid NOT NULL,
    data jsonb,
    ciphertext text,
    key_version integer,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT page_ai_comments_pkey PRIMARY KEY (id),
    CONSTRAINT page_ai_comments_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT page_ai_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT page_ai_comments_page_id_fkey FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
);
CREATE INDEX index_page_ai_comments_on_owner_and_created_at
    ON page_ai_comments (account_id, user_id, page_id, created_at);
