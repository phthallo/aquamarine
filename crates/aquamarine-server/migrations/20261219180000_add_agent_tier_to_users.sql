-- The tier the member set for one of their agents on the Agents screen
-- (`routes/agents.rs`): off, suggest, ask or auto. Null until set: the
-- agent then works as its workflows' own `enabled` and `saves` say. Setting
-- it also sets those, so runs need nothing new, except that a `suggest`
-- agent's proposals stay out of Needs you.
ALTER TABLE users ADD COLUMN agent_tier text;
ALTER TABLE users ADD CONSTRAINT users_agent_tier CHECK (agent_tier IS NULL OR (is_agent AND agent_tier IN ('off', 'suggest', 'ask', 'auto')));

-- The weekly report written for a member (`AgentsWeeklyJob`), one per week,
-- so that a report the member deleted is not written again.
CREATE TABLE agent_weekly_reports (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    week date NOT NULL,
    page_id uuid,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT agent_weekly_reports_pkey PRIMARY KEY (account_id, user_id, week)
);
ALTER TABLE agent_weekly_reports ADD CONSTRAINT fk_agent_weekly_reports_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE agent_weekly_reports ADD CONSTRAINT fk_agent_weekly_reports_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE agent_weekly_reports ADD CONSTRAINT fk_agent_weekly_reports_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE SET NULL;
