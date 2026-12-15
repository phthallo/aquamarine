-- The member who last changed a note's title or body, kept only while the
-- workspace has more than one member.
ALTER TABLE pages ADD COLUMN edited_by uuid REFERENCES users(id) ON DELETE SET NULL;
