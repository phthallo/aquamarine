-- The `stretch_id` of each change of the planned time that carried one
-- (`routes/focus.rs`), so that one sent again adds nothing.
ALTER TABLE focus_sessions ADD COLUMN stretch_ids uuid[] NOT NULL DEFAULT '{}';
