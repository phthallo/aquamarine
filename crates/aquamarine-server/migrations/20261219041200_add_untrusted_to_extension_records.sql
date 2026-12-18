-- A record a visitor filled in on a public form holds text from outside the
-- workspace; AI runs that read it are marked as having read outside text.
ALTER TABLE extension_records ADD COLUMN untrusted boolean NOT NULL DEFAULT false;
