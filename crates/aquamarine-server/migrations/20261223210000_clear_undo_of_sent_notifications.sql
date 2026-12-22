-- A sent notification can't be taken back, so its change no longer has an Undo.
UPDATE ai_actions SET undo = NULL
WHERE tool = 'notify_me' AND undo ->> 'kind' = 'destroy_notification';
