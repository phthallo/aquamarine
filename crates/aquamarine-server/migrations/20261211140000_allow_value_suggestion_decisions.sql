-- A value the model estimated for a note line is confirmed, typed over or
-- dismissed per line; the row keeps the number.
ALTER TABLE suggestion_decisions DROP CONSTRAINT suggestion_decisions_kind;
ALTER TABLE suggestion_decisions ADD CONSTRAINT suggestion_decisions_kind
    CHECK (kind IN ('link', 'task', 'event', 'note', 'person', 'check', 'value'));
ALTER TABLE suggestion_decisions DROP CONSTRAINT suggestion_decisions_decision;
ALTER TABLE suggestion_decisions ADD CONSTRAINT suggestion_decisions_decision
    CHECK (decision IN ('accepted', 'dismissed', 'auto', 'kept', 'undone', 'confirmed', 'typed'));
