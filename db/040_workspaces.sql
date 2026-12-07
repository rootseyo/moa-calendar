BEGIN;

-- Workspace (organization) layer above calendars.
-- kind='personal': one per user, holds that user's own calendars; only the user is a member.
-- kind='team': created explicitly; admins invite members and guests.
-- Calendar access itself still comes from members(owner/editor/viewer); workspace roles
-- govern workspace management and who may create calendars in a team workspace.
CREATE TABLE IF NOT EXISTS workspaces (
  id text PRIMARY KEY,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
  kind text NOT NULL DEFAULT 'team' CHECK(kind IN ('personal','team')),
  personal_user_id text UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK((kind = 'personal') = (personal_user_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK(role IN ('admin','member','guest')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id, user_id)
);
CREATE INDEX IF NOT EXISTS workspace_members_user ON workspace_members(user_id);

CREATE TABLE IF NOT EXISTS workspace_invites (
  token text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  role text NOT NULL CHECK(role IN ('admin','member','guest')),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  expires bigint NOT NULL,
  created_at bigint NOT NULL DEFAULT (extract(epoch FROM clock_timestamp()) * 1000)::bigint
);
CREATE INDEX IF NOT EXISTS workspace_invites_workspace ON workspace_invites(workspace_id);

-- Returns the user's personal workspace id, creating it (with the user as admin) if missing.
CREATE OR REPLACE FUNCTION ensure_personal_workspace(p_user_id text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE ws_id text;
BEGIN
  SELECT id INTO ws_id FROM workspaces WHERE personal_user_id = p_user_id;
  IF ws_id IS NULL THEN
    ws_id := 'ws_' || md5(p_user_id);
    INSERT INTO workspaces(id, name, kind, personal_user_id, created_by)
    VALUES (ws_id, 'Personal', 'personal', p_user_id, p_user_id)
    ON CONFLICT DO NOTHING;
    SELECT id INTO ws_id FROM workspaces WHERE personal_user_id = p_user_id;
  END IF;
  INSERT INTO workspace_members(workspace_id, user_id, role)
  VALUES (ws_id, p_user_id, 'admin')
  ON CONFLICT DO NOTHING;
  RETURN ws_id;
END $$;

-- Backfill: every existing user gets a personal workspace.
SELECT ensure_personal_workspace(id) FROM users;

ALTER TABLE calendars ADD COLUMN IF NOT EXISTS workspace_id text REFERENCES workspaces(id);
UPDATE calendars c SET workspace_id = w.id
FROM workspaces w
WHERE c.workspace_id IS NULL AND w.personal_user_id = c.owner;
ALTER TABLE calendars ALTER COLUMN workspace_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS calendars_workspace ON calendars(workspace_id);

-- Calendars inserted without a workspace land in the owner's personal workspace,
-- so every existing creation path keeps its current behavior.
CREATE OR REPLACE FUNCTION calendars_default_workspace() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.workspace_id IS NULL THEN
    NEW.workspace_id := ensure_personal_workspace(NEW.owner);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS calendars_default_workspace ON calendars;
CREATE TRIGGER calendars_default_workspace BEFORE INSERT ON calendars
FOR EACH ROW EXECUTE FUNCTION calendars_default_workspace();

-- New users get their personal workspace at sign-up.
CREATE OR REPLACE FUNCTION users_personal_workspace() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ensure_personal_workspace(NEW.id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS users_personal_workspace ON users;
CREATE TRIGGER users_personal_workspace AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION users_personal_workspace();

INSERT INTO schema_migrations(version) VALUES(40) ON CONFLICT DO NOTHING;

COMMIT;
