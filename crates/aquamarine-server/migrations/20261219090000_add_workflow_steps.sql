-- Two or more steps run in order in one run; null keeps the single step in
-- instructions or tool.
ALTER TABLE workflows ADD COLUMN steps jsonb;
-- Exactly one of instructions, tool and steps.
ALTER TABLE workflows DROP CONSTRAINT workflows_instructions_or_tool;
ALTER TABLE workflows ADD CONSTRAINT workflows_instructions_or_tool
    CHECK ((instructions IS NOT NULL)::int + (tool IS NOT NULL)::int + (steps IS NOT NULL)::int = 1);

-- A start a set time before or after a record's date: an event's start, a
-- task's due day, or the day after it is due. checked_through is how far
-- the schedule loop has looked, so each record fires once.
ALTER TABLE workflow_starts ADD COLUMN anchor text;
ALTER TABLE workflow_starts ADD COLUMN offset_minutes integer;
ALTER TABLE workflow_starts ADD COLUMN checked_through timestamp(6) without time zone;

-- Tokens a run's model calls used, summed over its turns.
ALTER TABLE ai_runs ADD COLUMN usage jsonb;
