-- The server stats page and opt-in crash reports.

-- Whether each person agreed to send crash reports, when, and which
-- wording they saw. Null means not asked yet.
ALTER TABLE users ADD COLUMN diagnostics_consent character varying;
ALTER TABLE users ADD COLUMN diagnostics_consent_at timestamp(6) without time zone;
ALTER TABLE users ADD COLUMN diagnostics_consent_version integer;
ALTER TABLE users ADD CONSTRAINT users_diagnostics_consent
    CHECK (diagnostics_consent IN ('granted', 'declined'));

-- One row per person, UTC day and platform they used the app on. The
-- nightly stats job deletes rows older than 35 days.
CREATE TABLE activity_days (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day date NOT NULL,
    platform character varying NOT NULL,
    CONSTRAINT activity_days_pkey PRIMARY KEY (day, user_id, platform),
    CONSTRAINT activity_days_platform CHECK (platform IN ('web', 'desktop', 'android', 'other'))
);

-- Counts for one UTC day; no row names a person.
CREATE TABLE instance_daily_stats (
    day date NOT NULL,
    signups integer NOT NULL,
    workspaces integer NOT NULL,
    onboarded integer NOT NULL,
    daily_active integer NOT NULL,
    weekly_active integer NOT NULL,
    monthly_active integer NOT NULL,
    active_by_platform jsonb DEFAULT '{}'::jsonb NOT NULL,
    retained_week_1 integer,
    cohort_week_1 integer,
    retained_week_4 integer,
    cohort_week_4 integer,
    sealed_workspaces integer NOT NULL,
    crash_reports integer NOT NULL,
    consent_granted integer NOT NULL,
    consent_declined integer NOT NULL,
    consent_unasked integer NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT instance_daily_stats_pkey PRIMARY KEY (day)
);

-- Scrubbed crash reports. No user, workspace, session or address is kept.
-- The nightly stats job deletes rows older than 90 days.
CREATE TABLE crash_reports (
    id uuid NOT NULL,
    fingerprint character varying NOT NULL,
    error_name character varying NOT NULL,
    message character varying,
    status integer,
    frames jsonb DEFAULT '[]'::jsonb NOT NULL,
    screen character varying NOT NULL,
    breadcrumbs jsonb DEFAULT '[]'::jsonb NOT NULL,
    app_version character varying NOT NULL,
    app_commit character varying NOT NULL,
    platform character varying NOT NULL,
    os character varying NOT NULL,
    browser character varying,
    pages_sealed boolean NOT NULL,
    received_hour timestamp(6) without time zone NOT NULL,
    CONSTRAINT crash_reports_pkey PRIMARY KEY (id)
);
CREATE INDEX index_crash_reports_on_fingerprint_and_received_hour
    ON crash_reports (fingerprint, received_hour);
CREATE INDEX index_crash_reports_on_received_hour ON crash_reports (received_hour);
