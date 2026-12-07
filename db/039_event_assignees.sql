BEGIN;

-- Originally shipped as 037_event_assignees.sql. Renumbered to 039; every statement is
-- idempotent so databases that already applied it as version 037 can run it again safely.
ALTER TABLE events ADD COLUMN IF NOT EXISTS assignee_id text;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'events_assignee_membership') THEN
  ALTER TABLE events ADD CONSTRAINT events_assignee_membership
   FOREIGN KEY (calendar_id, assignee_id) REFERENCES members(calendar_id, user_id);
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS events_assignee_idx ON events(calendar_id, assignee_id) WHERE assignee_id IS NOT NULL;

CREATE OR REPLACE FUNCTION clear_departing_member_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE events SET assignee_id = NULL, version = version + 1
  WHERE calendar_id = OLD.calendar_id AND assignee_id = OLD.user_id;
 RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS clear_departing_member_assignments ON members;
CREATE TRIGGER clear_departing_member_assignments
 BEFORE DELETE ON members FOR EACH ROW EXECUTE FUNCTION clear_departing_member_assignments();

INSERT INTO schema_migrations(version) VALUES(39) ON CONFLICT DO NOTHING;

COMMIT;
