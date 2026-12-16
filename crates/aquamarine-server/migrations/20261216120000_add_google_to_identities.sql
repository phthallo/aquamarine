-- The Google account linked for sign-in: its stable `sub`, and its address
-- for Settings to show. `email_address` is never taken from Google.
ALTER TABLE identities ADD COLUMN google_sub character varying;
ALTER TABLE identities ADD COLUMN google_email character varying;
CREATE UNIQUE INDEX index_identities_on_google_sub ON identities (google_sub);
