-- A change start may watch one installed extension's collection, and the
-- change log keeps which collection an extension record belonged to, so a
-- deleted record still names it.
ALTER TABLE workflow_starts
    ADD COLUMN extension_id text,
    ADD COLUMN collection text,
    ADD CONSTRAINT workflow_starts_collection
        CHECK ((extension_id IS NULL) = (collection IS NULL));
ALTER TABLE changes
    ADD COLUMN extension_id text,
    ADD COLUMN collection text;
