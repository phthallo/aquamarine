-- The session that made a change and its reach when it did: no session for
-- the server's own changes, and no scopes for a full session that is not an
-- extension's or a key token.
ALTER TABLE changes ADD COLUMN writer_id uuid;
ALTER TABLE changes ADD COLUMN writer_identity_id uuid;
ALTER TABLE changes ADD COLUMN writer_scopes text[];

-- A change from before has no writer and would start a full run, so every
-- change start reads on from the newest change.
UPDATE workflows w SET last_change_id = GREATEST(w.last_change_id,
    (SELECT max(c.id) FROM changes c WHERE c.account_id = w.account_id))
WHERE w.last_change_id IS NOT NULL;
