-- A manifest's workflow with runs_on "auto": runs_on then holds where it
-- runs now, device while anything it reaches is end-to-end encrypted and
-- server otherwise (`workflows::resolve_auto`).
ALTER TABLE workflows ADD COLUMN runs_on_auto boolean DEFAULT false NOT NULL;
