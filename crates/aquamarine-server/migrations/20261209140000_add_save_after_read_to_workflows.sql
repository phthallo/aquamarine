-- Whether a run its device drives may save changes outside encrypted
-- collections at once after it has read encrypted notes. A keyed run uses
-- its copy's own permission instead.
ALTER TABLE workflows ADD COLUMN save_after_read boolean NOT NULL DEFAULT false;
