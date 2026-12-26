-- An outside agent's level and exceptions as the member last set them, for
-- Settings to show. `scopes` decides what the token may do; an exception on
-- the same level as the rest is in no scope.
ALTER TABLE sessions ADD COLUMN access jsonb;
