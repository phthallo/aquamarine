-- The row of an entry says who writes its line: the server, when it has an
-- anchor, or else the app, which took it (`PUT /journal/:id/taken`) without
-- saying when it was written.
ALTER TABLE journal_entries ALTER COLUMN anchor DROP NOT NULL;
ALTER TABLE journal_entries ALTER COLUMN written_at DROP NOT NULL;
-- The server took the line out of the note again, so `anchor` can be another
-- entry's by now.
ALTER TABLE journal_entries ADD COLUMN left_note boolean NOT NULL DEFAULT false;
-- The AI run that read the entry. Kept when that run is deleted, so that the
-- entry is not read a second time.
ALTER TABLE journal_entries ADD COLUMN ai_run_id uuid;
-- The workflow the entry asked for, while it waits for the member's Run.
ALTER TABLE journal_entries ADD COLUMN workflow_id uuid;
ALTER TABLE journal_entries ADD CONSTRAINT fk_journal_entries_workflow FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE SET NULL;
-- It no longer waits: the member ran or dismissed it, or a newer entry that
-- asked for the same workflow took its place.
ALTER TABLE journal_entries ADD COLUMN workflow_answered boolean NOT NULL DEFAULT false;
-- The run its workflow starts with, when that has another entry's id because
-- that entry's request already waited.
ALTER TABLE journal_entries ADD COLUMN workflow_run_id uuid;
CREATE INDEX index_journal_entries_on_ai_run_id ON journal_entries (ai_run_id);
CREATE INDEX index_journal_entries_on_workflow_id ON journal_entries (workflow_id);
