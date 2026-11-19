-- Mistake checks in notes are dismissed and fixed like other suggestions.
ALTER TABLE suggestion_decisions DROP CONSTRAINT suggestion_decisions_kind;
ALTER TABLE suggestion_decisions ADD CONSTRAINT suggestion_decisions_kind
    CHECK (kind IN ('link', 'task', 'event', 'note', 'person', 'check'));
