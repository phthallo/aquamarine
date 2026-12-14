-- The names of the fields an update changed, such as `title` or
-- `starts_at`; never their values. `encrypted_text` stands for any change
-- to an end-to-end encrypted record's sealed text.
ALTER TABLE changes ADD COLUMN fields text[];
