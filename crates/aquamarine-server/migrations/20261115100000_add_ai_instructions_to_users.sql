-- The user's own instructions for the assistant. NULL means the server's
-- default instructions.
ALTER TABLE users ADD COLUMN ai_instructions text;
