-- What Undo of a merge needs of two end-to-end encrypted records, sealed by a
-- device under the collection's key and the merge's id. `data` then has only
-- the tags and the mark for outside text, which the server keeps itself.
ALTER TABLE record_merges ADD COLUMN ciphertext text;
ALTER TABLE record_merges ADD COLUMN key_version integer;
