-- What a text holds that another may hold too, each after its workspace: the
-- web addresses, without what differs between two addresses of one page
-- ("tides.example/moonday3"), and the names of the files and notes it links
-- ("file chart.png"). `about` finds the records that share one by these
-- indexes, and then compares the whole address or name in
-- src/routes/about/shared.rs. A host with other letters is "?". Cut to 200
-- characters, as an index entry has a limit. Written at once (fastupdate off),
-- since a list of entries still to be written would be read by each lookup.
CREATE FUNCTION record_ties(account uuid, written text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT ARRAY(
        SELECT DISTINCT account::text || ' ' || left(tie, 200) FROM (
            SELECT CASE WHEN host ~ '^[a-z0-9.-]+$' AND host !~ '(^|\.)xn--' THEN host ELSE '?' END
                || '/' || regexp_replace(
                    regexp_replace(rest, '([?&])(?:utm_[^=&]*|fbclid|gclid)(?:=[^&]*)?', '\1', 'gi'),
                    '%[0-9A-Fa-f]{2}|[^A-Za-z0-9]', '', 'g') AS tie
            FROM (
                SELECT rtrim(lower(m[1] COLLATE "C"), '._~') AS host, m[2] AS rest
                FROM regexp_matches(written,
                    'https?://(?:[^][\s<>"`\\|/?#()]*@)?([^][\s<>"`\\|/?#@:(),;!''*]+)(?::\d*)?([^][\s<>"`\\|#()]*)',
                    'gi') m
            ) address
            UNION ALL
            SELECT 'file ' || lower(btrim(regexp_replace(m[1], '^.*/', '')))
            FROM regexp_matches(written, '\[\[([^]|#]+)', 'g') m
            UNION ALL
            -- The file cards of a canvas, which is JSON.
            SELECT 'file ' || lower(regexp_replace(m[1], '^.*/', ''))
            FROM regexp_matches(CASE WHEN written LIKE '{%' THEN written END,
                '"file"\s*:\s*"([^"\\]+)"', 'g') m
        ) found
    )
$$;
CREATE INDEX index_pages_on_ties ON pages USING gin (record_ties(account_id, body)) WITH (fastupdate = off);
CREATE INDEX index_tasks_on_ties ON tasks USING gin (record_ties(account_id, title || E'\n' || notes))
    WITH (fastupdate = off);
CREATE INDEX index_calendar_events_on_ties ON calendar_events USING gin (record_ties(account_id,
    title || E'\n' || coalesce(description, '') || E'\n' || coalesce(location, '') || E'\n' || coalesce(meeting_url, '')))
    WITH (fastupdate = off);
