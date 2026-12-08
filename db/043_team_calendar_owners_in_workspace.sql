BEGIN;

-- Team-workspace calendars may only be administered by workspace admins/members.
-- One-off fix for calendars created before that rule: an administrator who is not in the
-- calendar's team workspace joins it as a member, and one who is only a guest becomes a member.
-- Calendars are not moved. Safe to run more than once.
WITH team_owners AS (
  SELECT DISTINCT c.workspace_id, o.user_id
  FROM calendars c
  JOIN workspaces w ON w.id = c.workspace_id AND w.kind = 'team'
  CROSS JOIN LATERAL (
    SELECT c.owner AS user_id
    UNION
    SELECT m.user_id FROM members m WHERE m.calendar_id = c.id AND m.role = 'owner'
  ) o
)
INSERT INTO workspace_members(workspace_id, user_id, role)
SELECT workspace_id, user_id, 'member' FROM team_owners
ON CONFLICT(workspace_id, user_id) DO UPDATE SET role = 'member'
WHERE workspace_members.role = 'guest';

INSERT INTO schema_migrations(version) VALUES(43) ON CONFLICT DO NOTHING;

COMMIT;
