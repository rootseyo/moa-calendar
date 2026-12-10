BEGIN;

ALTER TABLE events ADD COLUMN IF NOT EXISTS sort_order integer;

CREATE INDEX IF NOT EXISTS idx_events_calendar_sort_order
  ON events (calendar_id, sort_order)
  WHERE sort_order IS NOT NULL;

INSERT INTO schema_migrations(version) VALUES(46) ON CONFLICT DO NOTHING;

COMMIT;
