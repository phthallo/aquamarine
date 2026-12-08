-- The scopes an extension's workflow runs with for its member, from the
-- scope option that member picked. Null for a workflow the member made, and
-- for one set up before the member's choice was stored, which then runs with
-- the scopes of the extension's declaration.
ALTER TABLE workflows ADD COLUMN extension_scopes jsonb;
