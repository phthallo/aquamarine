-- What the links of a disconnected service were, so that the records are found
-- again by the service's own ids when it is connected again.
CREATE TABLE past_sync_links (
    account_id uuid NOT NULL,
    provider character varying NOT NULL,
    external_id character varying NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    external_version character varying,
    external_calendar_id character varying,
    external_fields jsonb,
    pushed_at timestamp(6) without time zone,
    pulled_at timestamp(6) without time zone,
    created_at timestamp(6) without time zone NOT NULL,
    ended_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT past_sync_links_pkey PRIMARY KEY (account_id, provider, external_id)
);
ALTER TABLE past_sync_links ADD CONSTRAINT fk_past_sync_links_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE;
