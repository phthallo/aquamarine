-- When a member's last visit to a channel began, and when the one before it ended
-- (src/routes/channels/left.rs). Empty for agents, and until a member comes back.
ALTER TABLE channel_places
  ADD COLUMN back_at timestamp(6) without time zone,
  ADD COLUMN left_at timestamp(6) without time zone;
