-- Vectors of the notes and canvases of the workspaces listed in
-- AQUAMARINE_MEANING_WORKSPACES, for search by meaning (`meaning.rs`). They are
-- private content: a vector tells what a text is about. Unlogged, so that no
-- copy is in the write-ahead log. A crash of the database empties the table,
-- and the server fills it again.
CREATE UNLOGGED TABLE page_passages (
    page_id uuid NOT NULL,
    account_id uuid NOT NULL,
    -- Which of the note's passages it is, from 0.
    place integer NOT NULL,
    -- `pages.edited_at` of the text that was cut.
    edited_at timestamp(6) without time zone NOT NULL,
    -- Only vectors of the same model can be compared.
    model character varying NOT NULL,
    -- HMAC-SHA256 of the note's id and the passage.
    hash bytea NOT NULL,
    -- 384 signed bytes, the largest of them 127 or -127: compare by angle.
    vector bytea NOT NULL,
    CONSTRAINT page_passages_pkey PRIMARY KEY (page_id, place),
    CONSTRAINT page_passages_page_id_fkey FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE
);
CREATE INDEX index_page_passages_on_account_id ON page_passages (account_id);
