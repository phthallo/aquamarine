-- The cards for a channel's plans and for its finished work can be put off
-- (src/routes/needs.rs). Their keys name the channel's row.
ALTER TABLE need_snoozes DROP CONSTRAINT need_snoozes_key;
ALTER TABLE need_snoozes ADD CONSTRAINT need_snoozes_key CHECK (key ~ '^((changes|question|plans|check|start|browser|stuck|follow_up):[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ask:[0-9a-f]{8})$');
