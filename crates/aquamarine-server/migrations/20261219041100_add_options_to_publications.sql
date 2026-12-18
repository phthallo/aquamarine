-- The settings of a note published as a booking page or a form: the
-- length and reach of the times a booking page offers, or the collection
-- and fields a form fills in.
ALTER TABLE publications ADD COLUMN options jsonb NOT NULL DEFAULT '{}'::jsonb;
