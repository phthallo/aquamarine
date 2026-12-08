-- What the user wrote about themselves for the assistant. NULL means none.
ALTER TABLE users ADD COLUMN ai_about_me text;
