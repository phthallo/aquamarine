-- The last use before the member's latest time away: a break at least as long
-- as their idle time, or one that ran outside work hours. It replaces
-- previous_seen_at, which kept the use before any break of five minutes.
ALTER TABLE member_presence ADD COLUMN away_seen_at timestamp(6) without time zone;
ALTER TABLE member_presence DROP COLUMN previous_seen_at;

-- Why a notification is held: quiet hours, the digest, focus, a meeting, or
-- the interruption budget. The welcome-back card lists what was held.
ALTER TABLE notification_holds ADD COLUMN reason character varying DEFAULT 'quiet' NOT NULL;
