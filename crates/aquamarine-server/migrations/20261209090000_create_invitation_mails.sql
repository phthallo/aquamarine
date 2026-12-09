-- One row per invitation mail the server queued, for the hourly limits per
-- inviting member and per workspace. Deleting or declining an invitation
-- leaves its rows, so a deleted invitation still counts.
CREATE TABLE invitation_mails (
    id bigserial PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    sent_by uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    sent_at timestamp(6) without time zone NOT NULL
);
CREATE INDEX index_invitation_mails_on_sent_by_and_sent_at ON invitation_mails (sent_by, sent_at);
CREATE INDEX index_invitation_mails_on_account_id_and_sent_at ON invitation_mails (account_id, sent_at);
