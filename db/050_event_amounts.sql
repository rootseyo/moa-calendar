BEGIN;

-- Money attached to an event, in Korean won. Kept apart from events on purpose: share pages, calendar feeds,
-- external sync and MCP read whole event rows, and none of them may show amounts.
CREATE TABLE IF NOT EXISTS event_amounts (
 event_id text PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('income','expense')),
 amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 999999999999),
 settled boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO schema_migrations(version) VALUES(50) ON CONFLICT DO NOTHING;

COMMIT;
