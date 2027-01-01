-- The words of an agent's message `quote_of`, in the same thread, that a member's
-- message is about (src/routes/channels.rs). No foreign key, as it would look through
-- all messages for each one that is deleted.
ALTER TABLE channel_messages ADD COLUMN quote text, ADD COLUMN quote_of uuid;
