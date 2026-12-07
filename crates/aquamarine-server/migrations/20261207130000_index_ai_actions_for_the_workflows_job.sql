-- The job that runs each minute reads `ai_actions` twice: for the earlier
-- ciphertexts kept for Undo that are a day old, and for the changes that
-- have waited for a device. Few rows match either, in a table that grows
-- with every change the assistant makes.
CREATE INDEX index_ai_actions_on_applied_at_with_kept_ciphertext ON ai_actions (applied_at)
    WHERE undo ->> 'kind' = 'sealed_page';
CREATE INDEX index_ai_actions_on_created_at_when_proposed ON ai_actions (created_at)
    WHERE status = 'proposed';
