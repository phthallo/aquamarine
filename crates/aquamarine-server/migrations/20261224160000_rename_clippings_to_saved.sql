-- The folder saved web pages go to is "Saved". A workspace that already has
-- a top-level "Saved" folder keeps both. The server cannot read an encrypted
-- title, so an encrypted "Clippings" folder keeps its name. An archived
-- folder of either name is left alone, as saving a page passes over it.
WITH renamed AS (
  UPDATE pages p
  SET title = 'Saved', updated_at = now() AT TIME ZONE 'utc', edited_at = now() AT TIME ZONE 'utc'
  WHERE p.title = 'Clippings' AND p.kind = 'folder' AND p.parent_id IS NULL
    AND NOT p.template AND p.ciphertext IS NULL AND p.archived_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM pages s
      WHERE s.account_id = p.account_id AND s.title = 'Saved' AND s.kind = 'folder'
        AND s.parent_id IS NULL AND NOT s.template AND s.archived_at IS NULL)
  RETURNING p.id, p.account_id
)
-- Devices learn of a change from this table.
INSERT INTO changes (account_id, record_type, record_id, action, created_at, fields)
SELECT account_id, 'Page', id, 'updated', now() AT TIME ZONE 'utc', ARRAY['title']
FROM renamed;

-- An installed "Clip summariser" names the folder in its instructions.
UPDATE workflows
SET instructions = replace(instructions, 'the top-level "Clippings" folder', 'the top-level "Saved" folder'),
    updated_at = now() AT TIME ZONE 'utc'
WHERE instructions LIKE '%the top-level "Clippings" folder%';
