-- People pages (G35): what was already proposed as a talk with someone, by
-- the SHA-256 of the note and person, and of the person and day, so each
-- is proposed once and a dismissed one doesn't come back.
CREATE TABLE people_mention_lines (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    hash text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT people_mention_lines_pkey PRIMARY KEY (account_id, user_id, hash)
);
ALTER TABLE people_mention_lines ADD CONSTRAINT fk_people_mention_lines_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE people_mention_lines ADD CONSTRAINT fk_people_mention_lines_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
