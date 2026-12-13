-- Filing a capture entry into a note, project or recipe is kept, undone,
-- accepted or dismissed like the other suggestion kinds.
ALTER TABLE suggestion_decisions DROP CONSTRAINT suggestion_decisions_kind;
ALTER TABLE suggestion_decisions ADD CONSTRAINT suggestion_decisions_kind
    CHECK (kind IN ('link', 'task', 'event', 'note', 'person', 'check', 'value', 'file'));
