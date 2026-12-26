-- The note whose text the member's outside agents get, and the digest of the
-- block they approved: null until they approve, '' once the note changed.
ALTER TABLE memberships ADD COLUMN agent_instructions_note uuid;
ALTER TABLE memberships ADD COLUMN agent_instructions_digest text;

-- Ends the approval with any change to the note's text, so that putting the
-- old text back doesn't send it again. A trigger, as several places write it.
CREATE FUNCTION stop_agent_instructions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE memberships SET agent_instructions_digest = ''
    WHERE account_id = NEW.account_id AND agent_instructions_note = NEW.id
      AND agent_instructions_digest IS NOT NULL;
  RETURN NULL;
END
$$;

CREATE TRIGGER stop_agent_instructions
  AFTER UPDATE OF body, ciphertext, archived_at ON pages
  FOR EACH ROW WHEN ((OLD.body, OLD.ciphertext, OLD.archived_at)
    IS DISTINCT FROM (NEW.body, NEW.ciphertext, NEW.archived_at))
  EXECUTE FUNCTION stop_agent_instructions();
