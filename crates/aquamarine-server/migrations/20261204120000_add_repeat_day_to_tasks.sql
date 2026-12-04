-- The day of the month a monthly repeat falls on, kept so a repeat that
-- started on the 31st returns to it after a shorter month.
ALTER TABLE tasks ADD COLUMN repeat_day smallint;
