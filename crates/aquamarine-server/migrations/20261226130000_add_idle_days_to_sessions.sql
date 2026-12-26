-- After how many days without use an outside agent's token is signed out;
-- 0 is never. Null for a session this never applies to: a browser, an app, a
-- runner, an extension, a token without a scope list, which a phone may have
-- signed in with, and one a sign-in in the browser extension or aq made.
ALTER TABLE sessions ADD COLUMN idle_days integer;
UPDATE sessions SET idle_days = 90
  WHERE kind = 'device' AND NOT interactive AND extension_id IS NULL AND scopes IS NOT NULL
    AND COALESCE(name, '') NOT IN ('Web app', 'Browser extension', 'aq command line');
