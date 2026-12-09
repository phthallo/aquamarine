-- Why a workflow run's change waits for the member although the workflow
-- saves at once: the run had read encrypted data and the change is to
-- something stored readable. Names only kinds of record, never their text.
ALTER TABLE ai_actions ADD COLUMN wait_reason text;
