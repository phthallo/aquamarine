-- The messages outside threads, for the chat of a channel whose threads are
-- long (`chat_numbers` in src/routes/channels.rs).
CREATE INDEX index_channel_messages_on_chat ON channel_messages (channel_id, number) WHERE thread_id IS NULL;
