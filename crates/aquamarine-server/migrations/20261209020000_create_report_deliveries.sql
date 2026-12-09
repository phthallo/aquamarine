-- Which daily and weekly report emails and Slack daily plans went out, one
-- row per member (null for a workspace's Slack plan), workspace, day in the
-- workspace's zone (the workday, or the last day of the week) and kind, so
-- that two report jobs, or a change of time zone, cannot send the same one
-- twice. Rows older than 30 days are deleted by the daily clean-up.
CREATE TABLE report_deliveries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    user_id uuid REFERENCES users (id) ON DELETE CASCADE,
    local_date date NOT NULL,
    kind character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL
);

CREATE UNIQUE INDEX index_report_deliveries_once
    ON report_deliveries (account_id, user_id, local_date, kind) NULLS NOT DISTINCT;
CREATE INDEX index_report_deliveries_on_user ON report_deliveries (user_id);
CREATE INDEX index_report_deliveries_on_created_at ON report_deliveries (created_at);
