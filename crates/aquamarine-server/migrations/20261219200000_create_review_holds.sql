-- The standing agent an agent user was installed from (`community/agents/`),
-- such as `reviewer`. A member has at most one of each.
ALTER TABLE users ADD COLUMN agent_slug text;
ALTER TABLE users ADD CONSTRAINT users_agent_slug CHECK (agent_slug IS NULL OR is_agent);
CREATE UNIQUE INDEX index_users_on_agent_slug ON users (account_id, owner_id, agent_slug) WHERE agent_slug IS NOT NULL;

-- What the Reviewer (`routes/ai/reviewer.rs`) found about one waiting change
-- set, by the run that proposed it. `held`: kept out of Needs you until the
-- member asks to see it; false when the Reviewer only adds the reason line.
-- `merged_into`: the older set it shows inside. `receipt_id`: the Reviewer's
-- own change, whose Undo deletes this row.
CREATE TABLE review_holds (
    ai_run_id uuid NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    reviewer_id uuid NOT NULL,
    receipt_id uuid,
    kind text NOT NULL,
    reason text NOT NULL,
    held boolean NOT NULL,
    merged_into uuid,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT review_holds_pkey PRIMARY KEY (ai_run_id),
    CONSTRAINT review_holds_kind CHECK (kind IN ('duplicate', 'stale', 'merged'))
);
CREATE INDEX index_review_holds_on_user ON review_holds (account_id, user_id);
ALTER TABLE review_holds ADD CONSTRAINT fk_review_holds_run FOREIGN KEY (ai_run_id) REFERENCES ai_runs(id) ON DELETE CASCADE;
ALTER TABLE review_holds ADD CONSTRAINT fk_review_holds_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE review_holds ADD CONSTRAINT fk_review_holds_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE review_holds ADD CONSTRAINT fk_review_holds_reviewer FOREIGN KEY (reviewer_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE review_holds ADD CONSTRAINT fk_review_holds_receipt FOREIGN KEY (receipt_id) REFERENCES ai_actions(id) ON DELETE SET NULL;
ALTER TABLE review_holds ADD CONSTRAINT fk_review_holds_merged_into FOREIGN KEY (merged_into) REFERENCES ai_runs(id) ON DELETE SET NULL;
