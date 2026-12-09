-- When the member was told that one of their workflows first ran on the
-- server with its key copy, because none of their devices took it.
ALTER TABLE memberships ADD COLUMN workflow_fallback_notified_at timestamp(6) without time zone;
