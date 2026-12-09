UPDATE tasks
SET created_by_kind = 'workflow', created_by = substr(created_by, length('Workflow: ') + 1)
WHERE created_by LIKE 'Workflow: %' AND created_by_kind IS NULL;

UPDATE tasks
SET created_by_kind = 'client'
WHERE created_by IS NOT NULL AND created_by_kind IS NULL;

ALTER TABLE tasks ADD CONSTRAINT tasks_created_by_with_kind
    CHECK ((created_by IS NULL) = (created_by_kind IS NULL));
