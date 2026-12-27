-- One row for each time a model was asked for a question about a member
-- (`routes/ai/member_questions.rs`); `id` is its run's, which the member can
-- delete. `about` is null when it gave no question. `outcome` is null while the
-- question waits. `saved` is where the answer went, for its Undo.
CREATE TABLE member_questions (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  about text,
  name text,
  question text,
  outcome text CHECK (outcome IN ('answered', 'dismissed', 'withdrawn')),
  saved jsonb,
  created_at timestamp(6) without time zone NOT NULL,
  decided_at timestamp(6) without time zone
);
CREATE INDEX index_member_questions_on_user_id ON member_questions (user_id, created_at);
CREATE INDEX index_member_questions_on_account_id ON member_questions (account_id);

-- The day, in the workspace's zone, that something to ask was last looked for.
ALTER TABLE memberships ADD COLUMN questions_checked_on date;
