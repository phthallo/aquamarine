-- Research agents (G28, G30).

-- A public page a member watches. The Page watchers agent reads it every
-- `every_hours` and writes what changed to the note `page_id`
-- ("Watching/<site>"). `last_text` is the article text it last read;
-- `failures` counts failed reads in a row.
CREATE TABLE web_watches (
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    url character varying NOT NULL,
    site character varying NOT NULL,
    page_id uuid,
    every_hours integer NOT NULL DEFAULT 24,
    last_text text,
    last_hash character varying,
    checked_at timestamp(6) without time zone,
    changed_at timestamp(6) without time zone,
    failures integer NOT NULL DEFAULT 0,
    created_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT web_watches_pkey PRIMARY KEY (id),
    CONSTRAINT web_watches_every_hours CHECK (every_hours >= 6)
);
CREATE UNIQUE INDEX index_web_watches_on_member_and_url ON web_watches (account_id, user_id, url);
ALTER TABLE web_watches ADD CONSTRAINT fk_web_watches_membership FOREIGN KEY (user_id, account_id) REFERENCES memberships(user_id, account_id) ON DELETE CASCADE;

-- A question line (`?` or "look up") the Question queue agent answered or
-- the member discarded, by the hash of its text, so it is never asked again.
CREATE TABLE agent_questions (
    account_id uuid NOT NULL,
    page_id uuid NOT NULL,
    hash character varying NOT NULL,
    status character varying NOT NULL,
    updated_at timestamp(6) without time zone NOT NULL,
    CONSTRAINT agent_questions_pkey PRIMARY KEY (account_id, page_id, hash)
);
ALTER TABLE agent_questions ADD CONSTRAINT fk_agent_questions_page FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
