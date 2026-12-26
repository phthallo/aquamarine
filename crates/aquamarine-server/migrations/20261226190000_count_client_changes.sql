-- The call or request in which an outside client made a change, and the
-- client's name then: several tokens can have the name. Empty for the server's
-- own changes, those of the member's own apps, and accepted suggestions.
ALTER TABLE changes ADD COLUMN call_id uuid;
ALTER TABLE changes ADD COLUMN caller text;
CREATE INDEX index_changes_on_client_calls ON changes (account_id, writer_identity_id, created_at)
  WHERE call_id IS NOT NULL;
-- The name of the client whose token made this one, which may have another
-- name: its changes count as that client's.
ALTER TABLE sessions ADD COLUMN client text;
-- The card of Needs you that a change waits in when its client had made too
-- many in a short time: one for each client of a member in a workspace.
ALTER TABLE ai_actions ADD COLUMN burst_id uuid;
