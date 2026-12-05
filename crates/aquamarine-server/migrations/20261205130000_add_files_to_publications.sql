-- The images a snapshot shows, as each embedded file name in lower case and
-- the id of the attachment it named when the page was published. Visitors
-- get only these attachments, never one given that name later.
ALTER TABLE publications ADD COLUMN files jsonb DEFAULT '{}'::jsonb NOT NULL;
