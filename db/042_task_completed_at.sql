BEGIN;

-- When a task was finished, so the To Do List can group completed items by month.
ALTER TABLE task_board_cards ADD COLUMN IF NOT EXISTS completed_at timestamptz;
UPDATE task_board_cards SET completed_at = updated_at WHERE status = 'done' AND completed_at IS NULL;

-- Every path that changes status (list, board drag, calendar To Do sync) goes through this.
CREATE OR REPLACE FUNCTION task_board_cards_completed_at() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'done' THEN
    IF TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'done' OR NEW.completed_at IS NULL THEN
      NEW.completed_at := COALESCE(CASE WHEN TG_OP = 'INSERT' THEN NEW.completed_at END, now());
    END IF;
  ELSE
    NEW.completed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS task_board_cards_completed_at ON task_board_cards;
CREATE TRIGGER task_board_cards_completed_at
  BEFORE INSERT OR UPDATE ON task_board_cards
  FOR EACH ROW EXECUTE FUNCTION task_board_cards_completed_at();

CREATE INDEX IF NOT EXISTS idx_task_board_cards_completed
  ON task_board_cards (calendar_id, completed_at DESC) WHERE status = 'done';

INSERT INTO schema_migrations(version) VALUES(42) ON CONFLICT DO NOTHING;
COMMIT;
