-- When the note's own content last changed. Unlike updated_at, which every
-- write moves for sync, a move, reorder, favourite or archive leaves it.
ALTER TABLE pages ADD COLUMN edited_at timestamp(6) without time zone;
UPDATE pages SET edited_at = updated_at;
-- The server stores UTC; the default covers rows inserted without it.
ALTER TABLE pages ALTER COLUMN edited_at SET NOT NULL,
  ALTER COLUMN edited_at SET DEFAULT (now() AT TIME ZONE 'utc');
