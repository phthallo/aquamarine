-- Wrong guesses made with the emailed link's proof, counted apart from
-- those made with the requester's `pending`, so that whoever asked for a
-- code cannot lock the link the code's owner was sent.
ALTER TABLE magic_links ADD COLUMN link_wrong_guesses integer NOT NULL DEFAULT 0;
