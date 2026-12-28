-- Since when a member has each line of their instructions
-- (`routes/ai/old_instructions.rs`), in microseconds since 1970: `lines`, by a
-- digest of the line's words, with the ids of the notes that the member kept
-- it against, and `before`, for the lines that were there already.
ALTER TABLE users ADD COLUMN ai_instruction_dates jsonb NOT NULL DEFAULT '{}';
UPDATE users SET ai_instruction_dates =
    jsonb_build_object('before', (extract(epoch FROM now()) * 1000000)::bigint)
  WHERE NOT is_agent AND btrim(ai_instructions) <> '';
