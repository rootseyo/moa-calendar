BEGIN;

-- Customer share links: read-only, filtered views of one calendar for people outside Moa
-- (a client family, a job site). Each link has its own label, filters and optional expiry,
-- and is revoked by setting revoked_at. The token is stored raw so managers can copy it again.
CREATE TABLE IF NOT EXISTS calendar_share_links (
  id text PRIMARY KEY,
  token text NOT NULL UNIQUE,
  calendar_id text NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  label text NOT NULL CHECK(length(label) BETWEEN 1 AND 80),
  -- 'all': every event of the calendar. 'assignees': only events assigned to assignee_ids.
  filter_mode text NOT NULL DEFAULT 'all' CHECK(filter_mode IN ('all','assignees')),
  assignee_ids text[] NOT NULL DEFAULT '{}',
  -- false: time and title only. true: also location and notes.
  show_details boolean NOT NULL DEFAULT false,
  range_start date,
  range_end date,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  view_count integer NOT NULL DEFAULT 0,
  last_viewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK(range_start IS NULL OR range_end IS NULL OR range_end >= range_start),
  CHECK(filter_mode = 'all' OR cardinality(assignee_ids) BETWEEN 1 AND 50)
);
CREATE INDEX IF NOT EXISTS calendar_share_links_calendar ON calendar_share_links(calendar_id, created_at DESC);

-- Workspace branding shown on customer share pages: an uploaded image (validated PNG, JPEG,
-- WebP or GIF up to 256 KB) or an https URL. Only one of the two is set.
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS logo_data bytea;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS logo_type text;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS logo_url text;
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS logo_updated_at timestamptz;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_logo_shape') THEN
  ALTER TABLE workspaces ADD CONSTRAINT workspaces_logo_shape CHECK(
   (logo_data IS NULL OR logo_url IS NULL)
   AND (logo_data IS NULL OR (logo_type IN ('image/png','image/jpeg','image/webp','image/gif') AND octet_length(logo_data) <= 262144))
   AND (logo_url IS NULL OR (logo_url LIKE 'https://%' AND length(logo_url) <= 500))
  );
 END IF;
END $$;

INSERT INTO schema_migrations(version) VALUES(44) ON CONFLICT DO NOTHING;

COMMIT;
