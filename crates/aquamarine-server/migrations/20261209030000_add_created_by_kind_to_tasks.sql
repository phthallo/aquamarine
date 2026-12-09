ALTER TABLE tasks ADD COLUMN created_by_kind character varying
    CONSTRAINT tasks_created_by_kind_check CHECK (created_by_kind IN ('client', 'workflow'));
