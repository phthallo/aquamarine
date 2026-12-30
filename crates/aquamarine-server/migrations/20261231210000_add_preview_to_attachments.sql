-- The length and a small picture of a video or a sound, made on the device
-- that added it: `{"seconds": 72, "picture": "<base64 JPEG>"}`. A sealed
-- file keeps them in its ciphertext.
ALTER TABLE attachments ADD COLUMN preview jsonb
    CONSTRAINT attachments_preview_check CHECK (preview IS NULL OR NOT sealed);
ALTER TABLE attachment_versions ADD COLUMN preview jsonb
    CONSTRAINT attachment_versions_preview_check CHECK (preview IS NULL OR NOT sealed);
