-- What a deleted task or event needs to come back (src/routes/deleted_items.rs),
-- for 30 days. A row is one delete: `id` is the task or event that was deleted
-- and `record_ids` has it and the tasks and events that went with it. `data` is
-- their rows, with their tags and handwriting, as JSON encrypted at rest.
-- Nothing but Activity's Undo reads it.
CREATE TABLE deleted_items (
    id uuid NOT NULL,
    account_id uuid NOT NULL,
    record_type character varying NOT NULL,
    record_ids uuid[] NOT NULL,
    extension_id character varying,
    data text NOT NULL,
    deleted_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT deleted_items_pkey PRIMARY KEY (id),
    CONSTRAINT deleted_items_record_type CHECK (record_type IN ('Task', 'CalendarEvent')),
    CONSTRAINT fk_deleted_items_account FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE INDEX index_deleted_items_on_account_id ON deleted_items (account_id);
CREATE INDEX index_deleted_items_on_deleted_at ON deleted_items (deleted_at);
