-- A card of Needs you that its member put off with Tomorrow. It waits again
-- from `back_on`, a day in the workspace's timezone. `key` holds an id, or for
-- a card that only the member's device has a short hash, and never text.
CREATE TABLE need_snoozes (
    account_id uuid NOT NULL,
    user_id uuid NOT NULL,
    key character varying NOT NULL,
    back_on date NOT NULL,
    CONSTRAINT need_snoozes_pkey PRIMARY KEY (account_id, user_id, key),
    CONSTRAINT need_snoozes_key CHECK (key ~ '^((changes|question|start|browser|stuck|follow_up):[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}|ask:[0-9a-f]{8})$'),
    CONSTRAINT fk_need_snoozes_membership FOREIGN KEY (user_id, account_id) REFERENCES memberships(user_id, account_id) ON DELETE CASCADE
);
CREATE INDEX index_need_snoozes_on_back_on ON need_snoozes (back_on);
