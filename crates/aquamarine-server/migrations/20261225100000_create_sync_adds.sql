-- Records being added to a service, from before the request until its answer is
-- saved as a link. The service adds a record once for each `add_id`, so
-- a row left by a lost answer is sent again with the same one.
CREATE TABLE sync_adds (
    connection_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_id uuid NOT NULL,
    add_id uuid NOT NULL,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT sync_adds_pkey PRIMARY KEY (connection_id, record_type, record_id)
);
ALTER TABLE sync_adds ADD CONSTRAINT fk_sync_adds_connection FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE;
