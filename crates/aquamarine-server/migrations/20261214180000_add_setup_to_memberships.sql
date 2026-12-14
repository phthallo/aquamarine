-- A member's own onboarding answers, kept until they finish onboarding.
ALTER TABLE memberships ADD COLUMN setup jsonb NOT NULL DEFAULT '{}';
