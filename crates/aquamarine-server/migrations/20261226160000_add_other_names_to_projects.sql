ALTER TABLE projects ADD COLUMN other_names character varying[] DEFAULT '{}'::character varying[] NOT NULL;
