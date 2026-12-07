BEGIN;

-- Home view a member chose: the calendar or the simple To Do List.
-- NULL means not chosen yet; new sign-ups are asked once. Existing members keep the calendar.
ALTER TABLE users ADD COLUMN IF NOT EXISTS view_mode text CHECK (view_mode IN ('calendar','todo'));
UPDATE users SET view_mode='calendar' WHERE view_mode IS NULL;

INSERT INTO schema_migrations(version) VALUES(37) ON CONFLICT DO NOTHING;
COMMIT;
