-- Parts of a question or a plan that the member fills (src/routes/ai/sheet.rs), and
-- what they picked when they answered: `picks` in words and the `open` questions.
ALTER TABLE channel_questions ADD COLUMN sheet jsonb, ADD COLUMN picks jsonb;
