-- The entries added through `POST /journal`, by the id the device picked, so
-- that one sent again is not written twice. The key holds the workspace and
-- the member, so nobody can take the id of someone else's entry. The words
-- are only in the note. The clean-up job deletes rows after 90 days.
CREATE TABLE journal_entries (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    id uuid NOT NULL,
    page_id uuid,
    anchor character varying NOT NULL,
    written_at timestamp(6) without time zone NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT journal_entries_pkey PRIMARY KEY (account_id, user_id, id)
);
ALTER TABLE journal_entries ADD CONSTRAINT fk_journal_entries_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE journal_entries ADD CONSTRAINT fk_journal_entries_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE journal_entries ADD CONSTRAINT fk_journal_entries_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE SET NULL;
CREATE INDEX index_journal_entries_on_user_id ON journal_entries (user_id);
CREATE INDEX index_journal_entries_on_page_id ON journal_entries (page_id);
CREATE INDEX index_journal_entries_on_created_at ON journal_entries (created_at);
