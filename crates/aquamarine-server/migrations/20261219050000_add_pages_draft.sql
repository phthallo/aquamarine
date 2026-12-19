-- A note the AI made from "make ..." in the assistant, saved at once and
-- waiting for the member to keep or discard it. Plain metadata: a sealed
-- note's draft flag says nothing of its text.
ALTER TABLE pages ADD COLUMN draft boolean DEFAULT false NOT NULL;
