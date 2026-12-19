-- When each member last used any of their devices in a workspace. Presence
-- (`src/presence.rs`) is worked out from it with the workday, focus and the
-- current event; nothing else about the use is kept.
CREATE TABLE member_presence (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    last_seen_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT member_presence_pkey PRIMARY KEY (account_id, user_id)
);
-- Leaving a workspace drops the row.
ALTER TABLE member_presence ADD CONSTRAINT fk_member_presence_membership FOREIGN KEY (user_id, account_id) REFERENCES memberships(user_id, account_id) ON DELETE CASCADE;

-- The member who started a focus session; null for sessions from before.
ALTER TABLE focus_sessions ADD COLUMN user_id uuid;
ALTER TABLE focus_sessions ADD CONSTRAINT fk_focus_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
