-- Questions that agents ask in a channel (src/routes/channels/questions.rs).
-- The question is a message, which says who asked, and this row beside it has
-- what a card needs. Its answer is a member's message, `answer_id`; `picked` is
-- true for one of the choices, false for typed words and null for a dismissal.
-- `for_id` is the member the agent is signed in for, `sign_in_id` the token's
-- session and `claim_id` the claim that the question holds. They have no foreign
-- key, for the reason that `task_claims.holder_id` has none. `task` is the task
-- when it was asked. `given_at` is when any agent was first given the answer,
-- which ends its Undo, and `read_at` when the session that asked was. `version`
-- counts the answers, their undos and the end. `kind` and `for_client` are for
-- other things that wait for an answer, or that another agent gets first.
CREATE TABLE channel_questions (
  message_id uuid PRIMARY KEY REFERENCES channel_messages (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'question',
  for_id uuid NOT NULL,
  for_client text NOT NULL DEFAULT '',
  sign_in_id uuid NOT NULL,
  claim_id uuid,
  question text NOT NULL,
  reason text NOT NULL,
  choices text[] NOT NULL,
  suggested smallint,
  standing jsonb,
  task jsonb,
  blocked boolean NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  answer_id uuid REFERENCES channel_messages (id) ON DELETE SET NULL,
  picked boolean,
  answered_at timestamp(6) without time zone,
  given_at timestamp(6) without time zone,
  read_at timestamp(6) without time zone,
  ended_at timestamp(6) without time zone,
  end_reason text CHECK (end_reason IN ('withdrawn', 'left')),
  asked_at timestamp(6) without time zone NOT NULL,
  changed_at timestamp(6) without time zone NOT NULL
);
CREATE UNIQUE INDEX index_channel_questions_on_answer_id ON channel_questions (answer_id);
CREATE INDEX index_channel_questions_on_claim_id ON channel_questions (claim_id);
CREATE INDEX index_channel_questions_on_changed_at ON channel_questions (account_id, changed_at);
CREATE INDEX index_channel_questions_on_for_id ON channel_questions (for_id, asked_at)
  WHERE answer_id IS NULL AND ended_at IS NULL;
