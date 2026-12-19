-- A proposed change that shows only as a suggestion mark in its note's
-- margin, never as a card in Needs you, and that waits for the member at
-- any tier: the notes agents' fuzzy links and out-of-date lines
-- (`routes/ai/rule_passes.rs`).
ALTER TABLE ai_actions ADD COLUMN margin_only boolean NOT NULL DEFAULT false;
