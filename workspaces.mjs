import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { DEFAULT_TIMEZONE, isValidTimeZone } from './public/timezone.js';

// Workspace (organization) layer. Calendar access still comes from members(owner/editor/viewer);
// workspace roles decide who manages the workspace and who may create calendars in it.
export const WORKSPACE_ROLES = ['admin', 'member', 'guest'];
export const WORKSPACE_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const hashToken = value => createHash('sha256').update(value).digest('hex');
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}
const validName = name => typeof name === 'string' && name.trim().length > 0 && name.trim().length <= 80 && !/[\x00-\x1f\x7f]/.test(name);

export async function listWorkspaces({ all, userId }) {
  return all(
    `SELECT w.id, w.name, w.kind, w.timezone, wm.role,
       (SELECT count(*)::int FROM workspace_members x WHERE x.workspace_id = w.id) AS member_count,
       (SELECT count(*)::int FROM calendars c WHERE c.workspace_id = w.id AND c.status = 'ACTIVE') AS calendar_count
     FROM workspace_members wm
     JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1
     ORDER BY CASE w.kind WHEN 'personal' THEN 0 ELSE 1 END, w.created_at, w.id`,
    userId
  );
}

export async function workspaceRole({ one, userId, workspaceId }) {
  const row = await one('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', workspaceId, userId);
  return row?.role || null;
}

export async function createWorkspace({ transaction, userId, name, timezone }) {
  if (!validName(name)) throw httpError(400, '워크스페이스 이름은 1~80자로 입력해 주세요.');
  const hasExplicitTz = timezone !== undefined && timezone !== null && timezone !== '';
  let tz = DEFAULT_TIMEZONE;
  if (hasExplicitTz) {
    if (!isValidTimeZone(timezone)) throw httpError(400, '올바른 시간대를 선택해 주세요.');
    tz = timezone;
  }
  const id = 'ws_' + randomUUID();
  await transaction(async client => {
    if (hasExplicitTz) {
      await client.query(
        "INSERT INTO workspaces(id, name, kind, timezone, created_by) VALUES($1, $2, 'team', $3, $4)",
        [id, name.trim(), tz, userId]
      );
    } else {
      await client.query(
        "INSERT INTO workspaces(id, name, kind, created_by) VALUES($1, $2, 'team', $3)",
        [id, name.trim(), userId]
      );
    }
    await client.query(
      "INSERT INTO workspace_members(workspace_id, user_id, role) VALUES($1, $2, 'admin')",
      [id, userId]
    );
  });
  return { id, name: name.trim(), kind: 'team', timezone: tz, role: 'admin' };
}

export async function getWorkspace({ one, all, userId, workspaceId, now = Date.now() }) {
  const ws = await one(
    `SELECT w.id, w.name, w.kind, w.timezone, wm.role
     FROM workspaces w JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $2
     WHERE w.id = $1`,
    workspaceId, userId
  );
  if (!ws) throw httpError(403, '이 워크스페이스에 접근할 권한이 없습니다.');
  const members = await all(
    `SELECT u.id, u.name, wm.role, wm.joined_at
     FROM workspace_members wm JOIN users u ON u.id = wm.user_id
     WHERE wm.workspace_id = $1
     ORDER BY CASE wm.role WHEN 'admin' THEN 0 WHEN 'member' THEN 1 ELSE 2 END, u.name, u.id`,
    workspaceId
  );
  const invites = ws.role === 'admin'
    ? await all(
      'SELECT token AS id, role, expires, created_at FROM workspace_invites WHERE workspace_id = $1 AND expires > $2 ORDER BY created_at DESC, token',
      workspaceId, now
    )
    : [];
  return { workspace: { id: ws.id, name: ws.name, kind: ws.kind, timezone: ws.timezone || DEFAULT_TIMEZONE }, role: ws.role, members, invites };
}

// Locks the workspace's membership rows and verifies the actor is an admin of a team workspace.
async function lockAsAdmin(client, workspaceId, actorId) {
  const ws = (await client.query('SELECT id, kind FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId])).rows[0];
  const rows = ws ? (await client.query(
    'SELECT user_id, role FROM workspace_members WHERE workspace_id = $1 FOR UPDATE',
    [workspaceId]
  )).rows : [];
  const actor = rows.find(r => r.user_id === actorId);
  if (!ws || !actor) throw httpError(403, '이 워크스페이스에 접근할 권한이 없습니다.');
  return { ws, rows, actor };
}

function requireAdmin(actor) {
  if (actor.role !== 'admin') throw httpError(403, '워크스페이스 관리자만 사용할 수 있는 기능입니다.');
}
function requireTeam(ws) {
  if (ws.kind !== 'team') throw httpError(400, '개인 워크스페이스에는 멤버를 초대할 수 없습니다.');
}

export async function updateWorkspace({ transaction, actorId, workspaceId, name, timezone }) {
  const hasName = name !== undefined;
  const hasTimezone = timezone !== undefined;
  if (!hasName && !hasTimezone) throw httpError(400, '변경할 항목을 입력해 주세요.');
  if (hasName && !validName(name)) throw httpError(400, '워크스페이스 이름은 1~80자로 입력해 주세요.');
  if (hasTimezone && !isValidTimeZone(timezone)) throw httpError(400, '올바른 시간대를 선택해 주세요.');
  return transaction(async client => {
    const { ws, actor } = await lockAsAdmin(client, workspaceId, actorId);
    requireAdmin(actor);
    if (hasName) requireTeam(ws);
    const sets = [];
    const params = [];
    if (hasName) { params.push(name.trim()); sets.push(`name = $${params.length}`); }
    if (hasTimezone) { params.push(timezone); sets.push(`timezone = $${params.length}`); }
    params.push(workspaceId);
    await client.query(`UPDATE workspaces SET ${sets.join(', ')}, updated_at = now() WHERE id = $${params.length}`, params);
    return { ok: true, ...(hasName ? { name: name.trim() } : {}), ...(hasTimezone ? { timezone } : {}) };
  });
}

export async function renameWorkspace({ transaction, actorId, workspaceId, name }) {
  return updateWorkspace({ transaction, actorId, workspaceId, name });
}

export async function createWorkspaceInvite({ transaction, actorId, workspaceId, role, now = Date.now() }) {
  const inviteRole = WORKSPACE_ROLES.includes(role) ? role : 'member';
  const raw = randomBytes(32).toString('base64url');
  const expires = now + WORKSPACE_INVITE_TTL_MS;
  await transaction(async client => {
    const { ws, actor } = await lockAsAdmin(client, workspaceId, actorId);
    requireAdmin(actor);
    requireTeam(ws);
    await client.query(
      'INSERT INTO workspace_invites(token, workspace_id, role, created_by, expires, created_at) VALUES($1, $2, $3, $4, $5, $6)',
      [hashToken(raw), workspaceId, inviteRole, actorId, expires, now]
    );
  });
  return { id: hashToken(raw), token: raw, role: inviteRole, expires };
}

export async function revokeWorkspaceInvite({ transaction, actorId, workspaceId, inviteId }) {
  return transaction(async client => {
    const { actor } = await lockAsAdmin(client, workspaceId, actorId);
    requireAdmin(actor);
    await client.query('DELETE FROM workspace_invites WHERE workspace_id = $1 AND token = $2', [workspaceId, inviteId]);
    return { ok: true };
  });
}

export async function acceptWorkspaceInvite({ transaction, userId, token, now = Date.now() }) {
  return transaction(async client => {
    const invite = (await client.query(
      'SELECT workspace_id, role FROM workspace_invites WHERE token = $1 AND expires > $2 FOR UPDATE',
      [hashToken(token), now]
    )).rows[0];
    if (!invite) throw httpError(404, '초대 링크가 만료되었거나 취소되었습니다.');
    // Existing members keep their current role; the link never downgrades or upgrades them.
    await client.query(
      'INSERT INTO workspace_members(workspace_id, user_id, role) VALUES($1, $2, $3) ON CONFLICT DO NOTHING',
      [invite.workspace_id, userId, invite.role]
    );
    return { id: invite.workspace_id };
  });
}

export async function updateWorkspaceMemberRole({ transaction, actorId, workspaceId, targetUserId, role }) {
  if (!WORKSPACE_ROLES.includes(role)) throw httpError(400, '올바른 역할을 선택해 주세요.');
  return transaction(async client => {
    const { ws, rows, actor } = await lockAsAdmin(client, workspaceId, actorId);
    requireAdmin(actor);
    requireTeam(ws);
    const target = rows.find(r => r.user_id === targetUserId);
    if (!target) throw httpError(404, '워크스페이스 멤버가 아닙니다.');
    if (target.role === 'admin' && role !== 'admin' && rows.filter(r => r.role === 'admin').length <= 1) {
      throw httpError(400, '워크스페이스에는 관리자가 한 명 이상 있어야 합니다.');
    }
    if (role === 'guest' && target.role !== 'guest') {
      const owned = (await client.query(
        `SELECT 1 FROM members m JOIN calendars c ON c.id = m.calendar_id
         WHERE c.workspace_id = $1 AND m.user_id = $2 AND m.role = 'owner' LIMIT 1`,
        [workspaceId, targetUserId]
      )).rows[0];
      if (owned) throw httpError(409, '이 워크스페이스에서 관리 중인 캘린더가 있어 게스트로 바꿀 수 없습니다. 먼저 다른 사람을 캘린더 관리자로 지정해 주세요.');
    }
    await client.query('UPDATE workspace_members SET role = $1 WHERE workspace_id = $2 AND user_id = $3', [role, workspaceId, targetUserId]);
    return { ok: true };
  });
}

// Admins remove anyone; any member may remove themselves (leave).
// Leaving a workspace also ends non-owner access to that workspace's calendars.
export async function removeWorkspaceMember({ transaction, actorId, workspaceId, targetUserId }) {
  return transaction(async client => {
    const { ws, rows, actor } = await lockAsAdmin(client, workspaceId, actorId);
    if (targetUserId !== actorId) requireAdmin(actor);
    if (ws.kind === 'personal') throw httpError(400, '개인 워크스페이스에서는 나갈 수 없습니다.');
    const target = rows.find(r => r.user_id === targetUserId);
    if (!target) throw httpError(404, '워크스페이스 멤버가 아닙니다.');
    if (target.role === 'admin' && rows.filter(r => r.role === 'admin').length <= 1) {
      throw httpError(400, '워크스페이스에는 관리자가 한 명 이상 있어야 합니다.');
    }
    const owned = (await client.query(
      `SELECT 1 FROM members m JOIN calendars c ON c.id = m.calendar_id
       WHERE c.workspace_id = $1 AND m.user_id = $2 AND m.role = 'owner' LIMIT 1`,
      [workspaceId, targetUserId]
    )).rows[0];
    if (owned) throw httpError(409, '이 워크스페이스에서 관리 중인 캘린더가 있습니다. 먼저 다른 사람을 캘린더 관리자로 지정해 주세요.');
    const removed = (await client.query(
      `DELETE FROM members m USING calendars c
       WHERE c.id = m.calendar_id AND c.workspace_id = $1 AND m.user_id = $2
       RETURNING m.calendar_id`,
      [workspaceId, targetUserId]
    )).rows.map(r => r.calendar_id);
    const at = Date.now();
    for (const calendarId of removed) {
      await client.query(
        'INSERT INTO removed_members VALUES($1, $2, $3) ON CONFLICT(calendar_id, user_id) DO UPDATE SET removed_at = excluded.removed_at',
        [calendarId, targetUserId, at]
      );
    }
    await client.query('DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [workspaceId, targetUserId]);
    return { ok: true, calendars: removed };
  });
}

// Resolves the workspace for a new calendar. Without an explicit id the calendar
// goes to the creator's personal workspace (the existing behavior).
export async function calendarWorkspaceFor({ client, userId, workspaceId }) {
  if (!workspaceId) {
    return (await client.query('SELECT ensure_personal_workspace($1) AS id', [userId])).rows[0].id;
  }
  const row = (await client.query(
    'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR SHARE',
    [workspaceId, userId]
  )).rows[0];
  if (!row) throw httpError(403, '이 워크스페이스에 접근할 권한이 없습니다.');
  if (row.role === 'guest') throw httpError(403, '게스트는 워크스페이스에 캘린더를 만들 수 없습니다.');
  return workspaceId;
}

// In a team workspace only admins and members may own (administer) a calendar.
// Guests cannot, and people outside the workspace must be invited to it first.
// Personal workspaces keep the old rule: any calendar participant may become an administrator.

// Returns null when userId may own calendarId, otherwise the reason ('outsider' | 'guest').
// Locks the target's workspace membership so a concurrent role change or removal waits.
export async function calendarOwnershipBlocker({ client, calendarId, userId }) {
  const cal = (await client.query(
    'SELECT w.id, w.kind FROM calendars c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = $1',
    [calendarId]
  )).rows[0];
  if (!cal || cal.kind !== 'team') return null;
  const row = (await client.query(
    'SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR SHARE',
    [cal.id, userId]
  )).rows[0];
  if (!row) return 'outsider';
  if (row.role === 'guest') return 'guest';
  return null;
}

export async function assertCanOwnCalendar({ client, calendarId, userId }) {
  const blocker = await calendarOwnershipBlocker({ client, calendarId, userId });
  if (blocker === 'outsider') throw httpError(409, '워크스페이스에 속하지 않은 사람은 캘린더 관리자가 될 수 없습니다. 먼저 워크스페이스에 멤버로 초대해 주세요.');
  if (blocker === 'guest') throw httpError(409, '게스트는 캘린더 관리자가 될 수 없습니다. 워크스페이스 관리자에게 멤버로 바꿔 달라고 요청해 주세요.');
}

// Hands a calendar to another participant. A calendar has exactly one administrator
// (members.calendar_one_owner), so the previous administrator stays on as an editor.
// Personal-workspace calendars follow their administrator into the new owner's personal
// workspace; team-workspace calendars stay put and require an eligible new owner.
export async function transferCalendarOwnership({ transaction, actorId, calendarId, targetUserId }) {
  if (typeof targetUserId !== 'string' || !targetUserId || targetUserId === actorId) {
    throw httpError(400, '관리자로 지정할 참여자를 선택해 주세요.');
  }
  return transaction(async client => {
    const actor = (await client.query(
      'SELECT role FROM members WHERE calendar_id = $1 AND user_id = $2 FOR UPDATE',
      [calendarId, actorId]
    )).rows[0];
    if (actor?.role !== 'owner') throw httpError(403, '관리자만 관리자를 지정할 수 있습니다.');
    const target = (await client.query(
      `SELECT m.role FROM members m JOIN users u ON u.id = m.user_id
       WHERE m.calendar_id = $1 AND m.user_id = $2 AND u.status = 'ACTIVE' FOR UPDATE OF m`,
      [calendarId, targetUserId]
    )).rows[0];
    if (!target) throw httpError(404, '참여자를 찾을 수 없습니다.');
    if (target.role === 'owner') throw httpError(400, '이미 관리자인 참여자입니다.');
    await assertCanOwnCalendar({ client, calendarId, userId: targetUserId });
    await client.query("UPDATE members SET role = 'editor' WHERE calendar_id = $1 AND user_id = $2", [calendarId, actorId]);
    await client.query("UPDATE members SET role = 'owner' WHERE calendar_id = $1 AND user_id = $2", [calendarId, targetUserId]);
    await client.query(
      `UPDATE calendars c SET owner = $2,
         workspace_id = CASE WHEN w.kind = 'personal' THEN ensure_personal_workspace($2) ELSE c.workspace_id END,
         updated_at = now()
       FROM workspaces w WHERE w.id = c.workspace_id AND c.id = $1`,
      [calendarId, targetUserId]
    );
    return { ok: true };
  });
}

// Someone who joins a team calendar through a calendar invite becomes a workspace guest
// so workspace admins can see and remove them. Existing workspace members keep their role.
export async function joinCalendarWorkspaceAsGuest({ client, calendarId, userId }) {
  await client.query(
    `INSERT INTO workspace_members(workspace_id, user_id, role)
     SELECT w.id, $2, 'guest' FROM calendars c JOIN workspaces w ON w.id = c.workspace_id
     WHERE c.id = $1 AND w.kind = 'team'
     ON CONFLICT DO NOTHING`,
    [calendarId, userId]
  );
}

// Called inside account deletion before the users row goes away: calendars handed to a
// successor move out of the deleted user's personal workspace, and team workspaces where
// the user was the only admin get a new admin.
export async function releaseUserWorkspaces(client, userId) {
  await client.query(
    `UPDATE calendars SET workspace_id = ensure_personal_workspace(owner), updated_at = now()
     WHERE owner <> $1 AND workspace_id = (SELECT id FROM workspaces WHERE personal_user_id = $1)`,
    [userId]
  );
  const soleAdmin = (await client.query(
    `SELECT wm.workspace_id FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.user_id = $1 AND wm.role = 'admin' AND w.kind = 'team'
       AND NOT EXISTS(SELECT 1 FROM workspace_members o WHERE o.workspace_id = wm.workspace_id AND o.role = 'admin' AND o.user_id <> $1)
     FOR UPDATE OF wm`,
    [userId]
  )).rows;
  for (const { workspace_id } of soleAdmin) {
    await client.query(
      `UPDATE workspace_members SET role = 'admin'
       WHERE workspace_id = $1 AND user_id = (
         SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND user_id <> $2
         ORDER BY CASE role WHEN 'member' THEN 0 ELSE 1 END, joined_at, user_id LIMIT 1)`,
      [workspace_id, userId]
    );
  }
}
