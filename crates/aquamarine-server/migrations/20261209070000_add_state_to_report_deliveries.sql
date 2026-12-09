-- A Slack daily plan is claimed as `sending` and committed before it is
-- posted, then marked `sent` or `failed`; a failed or abandoned one is
-- tried again by later report jobs within the late limit. Emails are
-- recorded as `sent` when their mail job is queued.
ALTER TABLE report_deliveries
    ADD COLUMN state character varying NOT NULL DEFAULT 'sent'
        CONSTRAINT report_deliveries_state_check CHECK (state IN ('sending', 'sent', 'failed')),
    ADD COLUMN attempts integer NOT NULL DEFAULT 1,
    ADD COLUMN claimed_at timestamp(6) without time zone;
