-- Closed sign-ups: server-wide settings that operators change without a
-- restart, and the requests for an account sent while sign-ups are closed.

CREATE TABLE server_settings (
    key character varying NOT NULL,
    value jsonb NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
    CONSTRAINT server_settings_pkey PRIMARY KEY (key)
);

-- `email_address` is trimmed and lowercased. `verified` is true when the
-- request came from a signed-in identity, whose address was proven.
CREATE TABLE access_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email_address character varying NOT NULL,
    note text,
    verified boolean DEFAULT false NOT NULL,
    approved_at timestamp(6) without time zone,
    approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT access_requests_pkey PRIMARY KEY (id),
    CONSTRAINT access_requests_note_length CHECK (char_length(note) <= 500)
);
CREATE UNIQUE INDEX index_access_requests_on_email_address ON access_requests (email_address);
