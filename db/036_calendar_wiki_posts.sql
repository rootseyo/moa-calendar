BEGIN;

CREATE TABLE IF NOT EXISTS calendar_wiki_posts (
 id text PRIMARY KEY,
 calendar_id text NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
 period text NOT NULL CHECK(period ~ '^[0-9]{4}-(0[1-9]|1[0-2])(-[0-9]{2})?$'),
 content text NOT NULL CHECK(length(content) <= 5000),
 version integer NOT NULL DEFAULT 1,
 updated_by text REFERENCES users(id) ON DELETE SET NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS calendar_wiki_posts_calendar_period_idx
 ON calendar_wiki_posts(calendar_id, period DESC, updated_at DESC);

CREATE OR REPLACE VIEW calendar_wiki_entries AS
 SELECT id, calendar_id, title, period, content, version, updated_at, false AS legacy
 FROM calendar_wiki_posts
 UNION ALL
 SELECT 'day-' || date, calendar_id, date, date, content, version, updated_at, true
 FROM calendar_notes WHERE btrim(content) <> ''
 UNION ALL
 SELECT 'month-' || month, calendar_id, month, month, content, version, updated_at, true
 FROM calendar_month_notes WHERE btrim(content) <> '';

INSERT INTO schema_migrations(version) VALUES(36) ON CONFLICT DO NOTHING;
COMMIT;
