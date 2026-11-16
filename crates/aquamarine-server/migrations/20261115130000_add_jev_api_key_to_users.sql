-- The user's TypeSafe Jev key, encrypted like a provider's key. NULL means
-- no key, so note suggestions never call Jev.
ALTER TABLE users ADD COLUMN jev_api_key text;
