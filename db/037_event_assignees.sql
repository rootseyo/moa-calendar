BEGIN;

ALTER TABLE events ADD COLUMN assignee_id text;
ALTER TABLE events ADD CONSTRAINT events_assignee_membership
 FOREIGN KEY (calendar_id, assignee_id) REFERENCES members(calendar_id, user_id);
CREATE INDEX events_assignee_idx ON events(calendar_id, assignee_id) WHERE assignee_id IS NOT NULL;

CREATE FUNCTION clear_departing_member_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE events SET assignee_id = NULL, version = version + 1
  WHERE calendar_id = OLD.calendar_id AND assignee_id = OLD.user_id;
 RETURN OLD;
END;
$$;

CREATE TRIGGER clear_departing_member_assignments
 BEFORE DELETE ON members FOR EACH ROW EXECUTE FUNCTION clear_departing_member_assignments();

COMMIT;
