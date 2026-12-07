ALTER TABLE workflows
    ADD COLUMN start_failures integer NOT NULL DEFAULT 0,
    ADD COLUMN limit_notified_at timestamp(6) without time zone,
    ADD COLUMN resumed_at timestamp(6) without time zone;
