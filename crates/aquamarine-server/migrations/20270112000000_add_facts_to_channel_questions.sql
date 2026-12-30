-- A short fact for each of a question's choices, such as its price, in their
-- order (src/routes/channels/questions.rs). Null when no choice has one.
ALTER TABLE channel_questions ADD COLUMN facts text[];
