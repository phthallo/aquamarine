ALTER TABLE memberships ADD COLUMN preferences jsonb DEFAULT '{}'::jsonb NOT NULL;
