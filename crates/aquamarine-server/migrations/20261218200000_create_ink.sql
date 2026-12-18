-- Handwriting on a note or a task's notes: one row per group of strokes,
-- with the text it is anchored to (routes/ink.rs). `data` is plain like the
-- page body; in a workspace whose pages are end-to-end encrypted it is null
-- and the device seals it into `ciphertext` under the pages key, whatever
-- the target. `field` is the part of the target the ink is on: "body" for
-- a note, "notes" for a task.
CREATE TABLE ink (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    account_id uuid NOT NULL,
    user_id uuid,
    target_kind text NOT NULL,
    target_id uuid NOT NULL,
    field text NOT NULL,
    data jsonb,
    ciphertext text,
    key_version integer,
    created_at timestamp(6) without time zone NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT ink_pkey PRIMARY KEY (id),
    CONSTRAINT ink_target_kind_check CHECK (target_kind IN ('page', 'task')),
    CONSTRAINT ink_account_id_fkey FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    CONSTRAINT ink_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX index_ink_on_target ON ink (account_id, target_kind, target_id, id);

-- The target is a page or a task, so no foreign key removes its ink: these
-- do, when the page or task is deleted for good. Archiving keeps it.
CREATE FUNCTION ink_delete_page() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ink WHERE target_kind = 'page' AND target_id = OLD.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER ink_delete_page
  AFTER DELETE ON pages
  FOR EACH ROW EXECUTE FUNCTION ink_delete_page();

CREATE FUNCTION ink_delete_task() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ink WHERE target_kind = 'task' AND target_id = OLD.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER ink_delete_task
  AFTER DELETE ON tasks
  FOR EACH ROW EXECUTE FUNCTION ink_delete_task();
