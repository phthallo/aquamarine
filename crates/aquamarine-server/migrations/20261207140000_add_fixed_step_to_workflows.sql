ALTER TABLE workflows
    ALTER COLUMN instructions DROP NOT NULL,
    ADD COLUMN tool text,
    ADD COLUMN tool_arguments jsonb,
    ADD CONSTRAINT workflows_instructions_or_tool CHECK ((instructions IS NULL) <> (tool IS NULL));
