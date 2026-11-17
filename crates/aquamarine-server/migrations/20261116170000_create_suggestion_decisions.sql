-- What each person did with an AI note suggestion, so a dismissed one stays
-- dismissed on every device. `data` is plain like a page's body; in a
-- workspace whose pages are end-to-end encrypted it is null and the device
-- seals it into `ciphertext` under the pages key.
CREATE TABLE suggestion_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    page_id uuid NOT NULL,
    kind character varying NOT NULL,
    decision character varying NOT NULL,
    data jsonb,
    ciphertext text,
    key_version integer,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT suggestion_decisions_pkey PRIMARY KEY (id),
    CONSTRAINT suggestion_decisions_kind CHECK (kind IN ('link', 'task', 'event', 'note', 'person')),
    CONSTRAINT suggestion_decisions_decision CHECK (decision IN ('accepted', 'dismissed', 'auto', 'kept', 'undone')),
    CONSTRAINT suggestion_decisions_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT suggestion_decisions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT suggestion_decisions_page_id_fkey FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
);
CREATE INDEX index_suggestion_decisions_on_owner_and_created_at
    ON suggestion_decisions (account_id, user_id, page_id, created_at);
