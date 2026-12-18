-- A local model is called by the member's device, never by the server
-- (routes/ai/providers.rs, POST /ai/runs).
ALTER TABLE ai_providers ADD COLUMN local boolean NOT NULL DEFAULT false;
