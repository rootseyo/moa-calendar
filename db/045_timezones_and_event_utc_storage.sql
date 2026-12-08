BEGIN;

-- 1. Workspace and user IANA timezone settings.
-- Existing workspaces default to 'Asia/Seoul' to preserve prior wall-clock semantics.
-- Users default to NULL (client falls back to browser timezone, then workspace timezone).
ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'Asia/Seoul';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_timezone_length') THEN
    ALTER TABLE workspaces ADD CONSTRAINT workspaces_timezone_length
      CHECK (length(timezone) BETWEEN 1 AND 100);
  END IF;
END $$;

ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_timezone_length') THEN
    ALTER TABLE users ADD CONSTRAINT users_timezone_length
      CHECK (timezone IS NULL OR length(timezone) BETWEEN 1 AND 100);
  END IF;
END $$;

-- 2. Typed UTC (timestamptz) columns for timed events and date columns for all-day events.
ALTER TABLE events ADD COLUMN IF NOT EXISTS start_at timestamptz;
ALTER TABLE events ADD COLUMN IF NOT EXISTS end_at timestamptz;
ALTER TABLE events ADD COLUMN IF NOT EXISTS start_date date;
ALTER TABLE events ADD COLUMN IF NOT EXISTS end_date date;

-- Lossless backfill of existing rows (prior timed rows were stored as Asia/Seoul wall-clock).
UPDATE events
SET start_date = left(start, 10)::date,
    end_date = left("end", 10)::date,
    start_at = NULL,
    end_at = NULL
WHERE all_day = true AND (start_date IS NULL OR end_date IS NULL);

UPDATE events
SET start_at = CASE
      WHEN start ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN start::timestamptz
      ELSE (replace(left(start, 16), 'T', ' ')::timestamp AT TIME ZONE 'Asia/Seoul')
    END,
    end_at = CASE
      WHEN "end" ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN "end"::timestamptz
      ELSE (replace(left("end", 16), 'T', ' ')::timestamp AT TIME ZONE 'Asia/Seoul')
    END,
    start_date = NULL,
    end_date = NULL
WHERE all_day = false AND (start_at IS NULL OR end_at IS NULL);

-- Normalize legacy text columns to canonical UTC ISO (timed) and YYYY-MM-DDT00:00 (all-day).
UPDATE events
SET start = to_char(start_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    "end" = to_char(end_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
WHERE all_day = false
  AND (start IS DISTINCT FROM to_char(start_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    OR "end" IS DISTINCT FROM to_char(end_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'));

UPDATE events
SET start = to_char(start_date, 'YYYY-MM-DD') || 'T00:00',
    "end" = to_char(end_date, 'YYYY-MM-DD') || 'T00:00'
WHERE all_day = true
  AND (start IS DISTINCT FROM (to_char(start_date, 'YYYY-MM-DD') || 'T00:00')
    OR "end" IS DISTINCT FROM (to_char(end_date, 'YYYY-MM-DD') || 'T00:00'));

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'events_time_shape') THEN
    ALTER TABLE events ADD CONSTRAINT events_time_shape CHECK (
      (all_day = true AND start_date IS NOT NULL AND end_date IS NOT NULL AND end_date > start_date AND start_at IS NULL AND end_at IS NULL)
      OR
      (all_day = false AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at AND start_date IS NULL AND end_date IS NULL)
    );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS events_calendar_start_at ON events(calendar_id, start_at) WHERE NOT all_day;
CREATE INDEX IF NOT EXISTS events_calendar_start_date ON events(calendar_id, start_date) WHERE all_day;

-- Keep typed columns (start_at/end_at, start_date/end_date) and legacy text columns in sync.
-- If a caller inserts/updates only legacy start/"end" text, derive typed values using UTC or
-- the calendar's workspace timezone.
CREATE OR REPLACE FUNCTION events_sync_time_columns() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ws_tz text;
BEGIN
  IF NEW.all_day THEN
    IF NEW.start_date IS NULL OR (TG_OP = 'UPDATE' AND NEW.start_date IS NOT DISTINCT FROM OLD.start_date AND NEW.start IS DISTINCT FROM OLD.start) THEN
      IF NEW.start IS NOT NULL THEN
        NEW.start_date := left(NEW.start, 10)::date;
      END IF;
    END IF;
    IF NEW.end_date IS NULL OR (TG_OP = 'UPDATE' AND NEW.end_date IS NOT DISTINCT FROM OLD.end_date AND NEW."end" IS DISTINCT FROM OLD."end") THEN
      IF NEW."end" IS NOT NULL THEN
        NEW.end_date := left(NEW."end", 10)::date;
      END IF;
    END IF;
    NEW.start_at := NULL;
    NEW.end_at := NULL;
    IF NEW.start_date IS NOT NULL THEN
      NEW.start := to_char(NEW.start_date, 'YYYY-MM-DD') || 'T00:00';
    END IF;
    IF NEW.end_date IS NOT NULL THEN
      NEW."end" := to_char(NEW.end_date, 'YYYY-MM-DD') || 'T00:00';
    END IF;
  ELSE
    IF NEW.start_at IS NULL OR (TG_OP = 'UPDATE' AND NEW.start_at IS NOT DISTINCT FROM OLD.start_at AND NEW.start IS DISTINCT FROM OLD.start) THEN
      IF NEW.start IS NOT NULL THEN
        IF NEW.start ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
          NEW.start_at := NEW.start::timestamptz;
        ELSE
          SELECT w.timezone INTO ws_tz FROM calendars c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = NEW.calendar_id;
          NEW.start_at := (replace(left(NEW.start, 16), 'T', ' ')::timestamp AT TIME ZONE COALESCE(ws_tz, 'Asia/Seoul'));
        END IF;
      END IF;
    END IF;
    IF NEW.end_at IS NULL OR (TG_OP = 'UPDATE' AND NEW.end_at IS NOT DISTINCT FROM OLD.end_at AND NEW."end" IS DISTINCT FROM OLD."end") THEN
      IF NEW."end" IS NOT NULL THEN
        IF NEW."end" ~ '(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
          NEW.end_at := NEW."end"::timestamptz;
        ELSE
          IF ws_tz IS NULL THEN
            SELECT w.timezone INTO ws_tz FROM calendars c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = NEW.calendar_id;
          END IF;
          NEW.end_at := (replace(left(NEW."end", 16), 'T', ' ')::timestamp AT TIME ZONE COALESCE(ws_tz, 'Asia/Seoul'));
        END IF;
      END IF;
    END IF;
    NEW.start_date := NULL;
    NEW.end_date := NULL;
    IF NEW.start_at IS NOT NULL THEN
      NEW.start := to_char(NEW.start_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    END IF;
    IF NEW.end_at IS NOT NULL THEN
      NEW."end" := to_char(NEW.end_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS events_sync_time_columns ON events;
CREATE TRIGGER events_sync_time_columns BEFORE INSERT OR UPDATE ON events
FOR EACH ROW EXECUTE FUNCTION events_sync_time_columns();

INSERT INTO schema_migrations(version) VALUES(45) ON CONFLICT DO NOTHING;

COMMIT;
