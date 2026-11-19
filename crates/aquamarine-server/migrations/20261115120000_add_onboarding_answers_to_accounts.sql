-- Onboarding's first answers: what the workspace is for ("uses") and the
-- usual hours ("hours"), so a resumed onboarding pre-fills from them again.
ALTER TABLE accounts ADD COLUMN onboarding_answers jsonb DEFAULT '{}'::jsonb NOT NULL;
