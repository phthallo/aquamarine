-- Tomorrow puts off what a channel's card has then (20270109000001). A plan or
-- finished work that comes later brings the card back, as its agent waits for it.
-- Not what Undo has wait again, which the member knows.
CREATE FUNCTION wake_channel_card() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  card text;
BEGIN
  IF TG_TABLE_NAME = 'task_briefs' THEN
    card := 'check:' || NEW.channel_id;
  ELSE
    SELECT 'plans:' || channel_id INTO card FROM channel_messages WHERE id = NEW.message_id;
  END IF;
  DELETE FROM need_snoozes
    WHERE account_id = NEW.account_id AND user_id = NEW.for_id AND key = card;
  RETURN NULL;
END
$$;

CREATE TRIGGER wake_channel_card_plan
  AFTER INSERT ON channel_questions
  FOR EACH ROW WHEN (NEW.kind = 'plan')
  EXECUTE FUNCTION wake_channel_card();
CREATE TRIGGER wake_channel_card_work
  AFTER UPDATE OF state ON task_briefs
  FOR EACH ROW WHEN (NEW.state = 'yours' AND OLD.state NOT IN ('yours', 'ended'))
  EXECUTE FUNCTION wake_channel_card();
