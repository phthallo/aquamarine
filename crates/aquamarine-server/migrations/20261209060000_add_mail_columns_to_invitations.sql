ALTER TABLE invitations
    ADD COLUMN created_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN mailed_by uuid REFERENCES users (id) ON DELETE SET NULL,
    ADD COLUMN mailed_at timestamp(6) without time zone;
