-- The decision model that labels note paragraphs: its API format, endpoint
-- and model. NULL means the default (TypeSafe's System One, Jev).
ALTER TABLE users RENAME COLUMN jev_api_key TO decision_api_key;
ALTER TABLE users ADD COLUMN decision_format character varying, ADD COLUMN decision_base_url character varying, ADD COLUMN decision_model character varying;
