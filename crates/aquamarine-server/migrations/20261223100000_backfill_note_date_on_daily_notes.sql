-- The inner join on real days leaves out titles such as 2026-02-31.
UPDATE pages p SET note_date = p.title
FROM (SELECT to_char(day, 'YYYY-MM-DD') AS title
      FROM generate_series(timestamp '1900-01-01', timestamp '2199-12-31', interval '1 day') day) days
WHERE p.title = days.title AND p.kind = 'page' AND NOT p.template
  AND p.ciphertext IS NULL AND p.note_date IS NULL;
