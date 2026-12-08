import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { english } from '../public/translations.js';
import { japanese } from '../public/japanese.js';

const origin = 'http://localhost:3199';
process.env.APP_URL = origin;
process.env.DEMO_MODE = 'true';
if (process.env.TEST_DATABASE_URL) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
} else if (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('/share_schedule_db')) {
  process.env.DATABASE_URL = process.env.DATABASE_URL.replace('/share_schedule_db', '/share_schedule_test_db');
}
process.env.GOOGLE_CLIENT_ID = 'oauth-test-client';
process.env.GOOGLE_CLIENT_SECRET = 'oauth-test-secret';
process.env.OAUTH_TOKEN_ENCRYPTION_KEY = '12'.repeat(32);

const { server, db } = await import('../server.mjs');

async function request(path, { cookie, method = 'GET', data } = {}) {
  const req = new Readable({ read() { this.push(data ? JSON.stringify(data) : null); if (data) this.push(null); } });
  req.method = method;
  req.url = path;
  req.headers = { origin, ...(cookie ? { cookie } : {}) };
  const res = new EventEmitter();
  res.headers = {};
  res.status = 200;
  res.text = '';
  res.setHeader = (k, v) => (res.headers[k.toLowerCase()] = v);
  res.writeHead = (status, headers = {}) => { res.status = status; res.headersSent = true; for (const [k, v] of Object.entries(headers)) res.setHeader(k, v); };
  res.write = chunk => { res.text += chunk; return true; };
  res.end = chunk => { if (chunk) res.write(chunk); res.emit('finish'); };
  const done = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`request ${path} timeout`)), 5000);
    res.once('finish', () => {
      clearTimeout(t);
      resolve({ status: res.status, data: res.text ? JSON.parse(res.text) : null, cookie: res.headers['set-cookie']?.split(';')[0] });
    });
  });
  server.emit('request', req, res);
  return done;
}

async function person(name) {
  const cookie = (await request('/auth/demo', { method: 'POST', data: { name } })).cookie;
  const me = await request('/api/me', { cookie });
  return { cookie, id: me.data.user.id };
}

let dbAvailable = false;
const TRUNCATE = 'TRUNCATE users, calendars, sessions, invites, invite_signups, events, oauth, admin_actions, workspaces CASCADE';
before(async () => {
  try {
    const client = await Promise.race([
      db.connect(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1500)),
    ]);
    client.release();
    dbAvailable = true;
    await db.query(TRUNCATE);
  } catch {
    console.log('PostgreSQL test DB not reachable, skipping live DB tests.');
  }
});
after(async () => {
  if (dbAvailable) {
    try { await db.query(TRUNCATE); await db.end(); } catch {}
  }
});

async function teamCalendar() {
  const admin = await person('관리자');
  const member = await person('팀원');
  const guest = await person('게스트');
  const outsider = await person('외부인');
  const ws = (await request('/api/workspaces', { cookie: admin.cookie, method: 'POST', data: { name: 'Crew' } })).data;
  for (const [who, role] of [[member, 'member'], [guest, 'guest']]) {
    const invite = await request(`/api/workspaces/${ws.id}/invites`, { cookie: admin.cookie, method: 'POST', data: { role } });
    assert.equal(invite.status, 201);
    assert.equal((await request(`/api/workspace-invites/${invite.data.token}`, { cookie: who.cookie, method: 'POST', data: {} })).status, 200);
  }
  const cal = await request('/api/calendars', { cookie: admin.cookie, method: 'POST', data: { name: '현장 일정', workspace_id: ws.id } });
  assert.equal(cal.status, 201);
  return { admin, member, guest, outsider, ws, calendarId: cal.data.id };
}

async function joinCalendar(calendarId, ownerCookie, who) {
  const invite = await request(`/api/calendars/${calendarId}/invites`, { cookie: ownerCookie, method: 'POST', data: { role: 'editor' } });
  assert.equal(invite.status, 200);
  const joined = await request(`/api${new URL(invite.data.url).pathname}`, { cookie: who.cookie, method: 'POST', data: {} });
  assert.equal(joined.status, 200);
}

const workspaceRole = async (workspaceId, userId) =>
  (await db.query('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [workspaceId, userId])).rows[0]?.role || null;

test('team calendar ownership goes only to workspace admins and members', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const { admin, member, guest, outsider, ws, calendarId } = await teamCalendar();
  await joinCalendar(calendarId, admin.cookie, member);
  await joinCalendar(calendarId, admin.cookie, guest);
  // A legacy participant who never joined the workspace (from before invites added guests).
  await db.query("INSERT INTO members VALUES($1, $2, 'editor')", [calendarId, outsider.id]);

  const details = await request(`/api/calendars/${calendarId}/details`, { cookie: admin.cookie });
  assert.equal(details.data.calendar.in_team_workspace, true);
  const eligible = Object.fromEntries(details.data.members.map(p => [p.id, p.can_own]));
  assert.deepEqual(eligible, { [admin.id]: true, [member.id]: true, [guest.id]: false, [outsider.id]: false });

  const toOutsider = await request(`/api/calendars/${calendarId}/administrator`, { cookie: admin.cookie, method: 'PUT', data: { user_id: outsider.id } });
  assert.equal(toOutsider.status, 409);
  assert.match(toOutsider.data.error, /먼저 워크스페이스에 멤버로 초대해 주세요/);

  const toGuest = await request(`/api/calendars/${calendarId}/administrator`, { cookie: admin.cookie, method: 'PUT', data: { user_id: guest.id } });
  assert.equal(toGuest.status, 409);
  assert.match(toGuest.data.error, /게스트는 캘린더 관리자가 될 수 없습니다/);
  for (const message of [toOutsider.data.error, toGuest.data.error]) {
    assert.ok(english[message] && japanese[message], `missing translation for ${message}`);
  }
  assert.match(english[toOutsider.data.error], /Invite this person to the workspace/);

  const toMember = await request(`/api/calendars/${calendarId}/administrator`, { cookie: admin.cookie, method: 'PUT', data: { user_id: member.id } });
  assert.equal(toMember.status, 200);
  const roles = Object.fromEntries((await db.query('SELECT user_id, role FROM members WHERE calendar_id = $1', [calendarId])).rows.map(r => [r.user_id, r.role]));
  assert.equal(roles[member.id], 'owner');
  assert.equal(roles[admin.id], 'editor');
  const cal = (await db.query('SELECT owner, workspace_id FROM calendars WHERE id = $1', [calendarId])).rows[0];
  assert.deepEqual(cal, { owner: member.id, workspace_id: ws.id });

  // The new administrator cannot be demoted to guest while they administer a workspace calendar.
  const demote = await request(`/api/workspaces/${ws.id}/members/${encodeURIComponent(member.id)}`, { cookie: admin.cookie, method: 'PATCH', data: { role: 'guest' } });
  assert.equal(demote.status, 409);
});

test('personal calendars can still be handed to any participant and follow the new owner', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const owner = await person('개인 소유자');
  const friend = await person('친구');
  const cal = await request('/api/calendars', { cookie: owner.cookie, method: 'POST', data: { name: '가족' } });
  await joinCalendar(cal.data.id, owner.cookie, friend);
  assert.equal(await workspaceRole(cal.data.workspace_id, friend.id), null);
  const res = await request(`/api/calendars/${cal.data.id}/administrator`, { cookie: owner.cookie, method: 'PUT', data: { user_id: friend.id } });
  assert.equal(res.status, 200);
  const row = (await db.query('SELECT c.owner, w.personal_user_id FROM calendars c JOIN workspaces w ON w.id = c.workspace_id WHERE c.id = $1', [cal.data.id])).rows[0];
  assert.deepEqual(row, { owner: friend.id, personal_user_id: friend.id });
});

test('outsider accepting a team calendar invite becomes a workspace guest, and removing the guest revokes access', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const { admin, member, outsider, ws, calendarId } = await teamCalendar();
  assert.equal(await workspaceRole(ws.id, outsider.id), null);
  await joinCalendar(calendarId, admin.cookie, outsider);
  assert.equal(await workspaceRole(ws.id, outsider.id), 'guest');
  // Existing workspace members keep their role.
  await joinCalendar(calendarId, admin.cookie, member);
  assert.equal(await workspaceRole(ws.id, member.id), 'member');

  const listing = await request(`/api/workspaces/${ws.id}`, { cookie: admin.cookie });
  assert.ok(listing.data.members.some(p => p.id === outsider.id && p.role === 'guest'));
  assert.equal((await request(`/api/calendars/${calendarId}/access`, { cookie: outsider.cookie })).status, 200);

  const removed = await request(`/api/workspaces/${ws.id}/members/${encodeURIComponent(outsider.id)}`, { cookie: admin.cookie, method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(await workspaceRole(ws.id, outsider.id), null);
  assert.equal((await request(`/api/calendars/${calendarId}/access`, { cookie: outsider.cookie })).status, 403);
  assert.equal((await db.query('SELECT 1 FROM members WHERE calendar_id = $1 AND user_id = $2', [calendarId, outsider.id])).rowCount, 0);
});
