-- The sentences around `source_text` in its note, for a change suggested
-- after a meeting (`routes/ai/meeting_notes.rs`), so that a later run doesn't
-- suggest it again from more or less of the sentence. Never answered. It goes
-- when `source_text` goes or changes, whatever takes it out.
ALTER TABLE ai_actions ADD COLUMN source_around text;

CREATE FUNCTION forget_source_around() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.source_around := NULL;
  RETURN NEW;
END
$$;

CREATE TRIGGER forget_source_around
  BEFORE UPDATE OF arguments ON ai_actions
  FOR EACH ROW WHEN (OLD.source_around IS NOT NULL AND
    NEW.arguments ->> 'source_text' IS DISTINCT FROM OLD.arguments ->> 'source_text')
  EXECUTE FUNCTION forget_source_around();
