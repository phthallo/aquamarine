-- What a change that the member's app proposed says, where notes are end-to-
-- end encrypted: its arguments and summary, sealed with the notes' key and
-- bound to `id`. The change's own row in ai_actions has only the note's id.
CREATE TABLE sealed_changes (
    id uuid PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    action_id uuid NOT NULL REFERENCES ai_actions (id) ON DELETE CASCADE,
    -- Always null. A move to a new key reads it (`attached_sources`).
    data jsonb,
    ciphertext text NOT NULL,
    key_version integer NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT sealed_changes_without_text CHECK (data IS NULL)
);

CREATE UNIQUE INDEX index_sealed_changes_on_action_id ON sealed_changes (action_id);
CREATE INDEX index_sealed_changes_on_account_id ON sealed_changes (account_id);

-- A browser task's messages wait here for the member's app when it runs the
-- task, encrypted with a key that the server never has.
ALTER TABLE browser_task_messages ADD COLUMN seq bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE browser_task_messages ADD COLUMN sealed text;
