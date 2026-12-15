-- The kind of page the snapshot was taken from: a note's body is Markdown,
-- a canvas's is the canvas as publishing keeps it.
ALTER TABLE publications ADD COLUMN kind text NOT NULL DEFAULT 'page';
