-- The task agents' memory (WP 7.5, `ai/workspace/task_agents.rs`). Ids and
-- counts only: no task or note text, so sealed workspaces keep these too.

-- Stuck detector (G22): a task the rule pass flagged for a member. It shows
-- in Needs you while `kept_at` is null. Keep sets `kept_at` and `kept_moves`;
-- the task comes back after 3 more moves or 14 more idle days.
CREATE TABLE stuck_tasks (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    task_id uuid NOT NULL,
    -- The agent whose workflow flagged it, for its group in Needs you.
    agent_id uuid,
    -- `moved` or `idle`.
    reason text NOT NULL,
    moves integer NOT NULL,
    flagged_at timestamp(6) without time zone NOT NULL,
    kept_at timestamp(6) without time zone,
    kept_moves integer NOT NULL DEFAULT 0,
    CONSTRAINT stuck_tasks_pkey PRIMARY KEY (account_id, user_id, task_id),
    CONSTRAINT stuck_tasks_reason CHECK (reason IN ('moved', 'idle'))
);
ALTER TABLE stuck_tasks ADD CONSTRAINT fk_stuck_tasks_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE stuck_tasks ADD CONSTRAINT fk_stuck_tasks_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE stuck_tasks ADD CONSTRAINT fk_stuck_tasks_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE;
ALTER TABLE stuck_tasks ADD CONSTRAINT fk_stuck_tasks_agent FOREIGN KEY (agent_id) REFERENCES users(id) ON DELETE SET NULL;

-- Commitment catcher (G23): the lines already read as promises, by the
-- SHA-256 of the note id and the line, so a line is proposed once.
CREATE TABLE commitment_lines (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    hash text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT commitment_lines_pkey PRIMARY KEY (account_id, user_id, hash)
);
ALTER TABLE commitment_lines ADD CONSTRAINT fk_commitment_lines_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE commitment_lines ADD CONSTRAINT fk_commitment_lines_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Waiting-on (G24): a follow-up drafted for a paused task linked to a
-- person. Never sent: Mark sent sets `sent_at`, and a new one is drafted
-- only after the task waits as long again.
CREATE TABLE follow_ups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    task_id uuid NOT NULL,
    -- `people/<record id>`, as in `tasks.record_refs`.
    person_ref text NOT NULL,
    text text NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    sent_at timestamp(6) without time zone,
    CONSTRAINT follow_ups_pkey PRIMARY KEY (id)
);
CREATE INDEX index_follow_ups_on_user ON follow_ups (account_id, user_id, task_id);
ALTER TABLE follow_ups ADD CONSTRAINT fk_follow_ups_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE follow_ups ADD CONSTRAINT fk_follow_ups_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE follow_ups ADD CONSTRAINT fk_follow_ups_task FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE;

-- Best hours (G26): the member's best stretch of the workday, as minutes
-- after midnight in the workspace's zone, from the last 28 days.
CREATE TABLE best_hours (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    start_minute integer NOT NULL,
    end_minute integer NOT NULL,
    samples integer NOT NULL,
    computed_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT best_hours_pkey PRIMARY KEY (account_id, user_id),
    CONSTRAINT best_hours_range CHECK (0 <= start_minute AND start_minute < end_minute AND end_minute <= 1440)
);
ALTER TABLE best_hours ADD CONSTRAINT fk_best_hours_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE best_hours ADD CONSTRAINT fk_best_hours_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

-- Close-out (G25): the workdays already closed for a member, so going away
-- twice in one evening closes the day once.
CREATE TABLE close_outs (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    day date NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT close_outs_pkey PRIMARY KEY (account_id, user_id, day)
);
ALTER TABLE close_outs ADD CONSTRAINT fk_close_outs_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE close_outs ADD CONSTRAINT fk_close_outs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
