-- What `context_now` reads besides presence. Only the latest screen is kept,
-- never a history: the screen's route head and, on a record's screen, that
-- record's type and id, with when the app last reported them.
ALTER TABLE member_presence ADD COLUMN previous_seen_at timestamp(6) without time zone;
ALTER TABLE member_presence ADD COLUMN screen character varying;
ALTER TABLE member_presence ADD COLUMN record_type character varying;
ALTER TABLE member_presence ADD COLUMN record_id uuid;
ALTER TABLE member_presence ADD COLUMN screen_at timestamp(6) without time zone;

-- Whether an MCP token may call `context_now`; off until the member turns it on.
ALTER TABLE sessions ADD COLUMN share_context boolean DEFAULT false NOT NULL;
