-- Addresses left on the homepage to hear when the hosted server launches.
-- `email_address` is trimmed and lowercased. Nothing else about the person
-- is kept.

CREATE TABLE launch_signups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email_address character varying NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT launch_signups_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX index_launch_signups_on_email_address ON launch_signups (email_address);
