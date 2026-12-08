import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { english } from '../public/translations.js';
import { japanese } from '../public/japanese.js';
import {
  canManageShareLinks, normalizeLinkInput, monthWindow, parseLogoDataUrl, validateLogoUrl,
  renderEventsSection, renderCustomerSharePage, shareLinkCsp, pickLanguage, createShareStreamHub
} from '../customer-shares.mjs';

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

function rawRequest(path, { cookie, method = 'GET', data, headers = {} } = {}) {
  const payload = data === undefined ? null : (typeof data === 'string' ? data : JSON.stringify(data));
  const req = new Readable({ read() { this.push(payload); if (payload !== null) this.push(null); } });
  req.method = method;
  req.url = path;
  req.headers = { origin, ...(cookie ? { cookie } : {}), ...headers };
  const res = new EventEmitter();
  res.headers = {};
  res.status = 200;
  res.chunks = [];
  Object.defineProperty(res, 'statusCode', { get: () => res.status, set: v => { res.status = v; } });
  res.setHeader = (k, v) => (res.headers[k.toLowerCase()] = v);
  res.getHeader = k => res.headers[k.toLowerCase()];
  res.writeHead = (status, hs = {}) => { res.status = status; res.headersSent = true; for (const [k, v] of Object.entries(hs)) res.setHeader(k, v); };
  res.write = chunk => { res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
  res.end = chunk => { if (chunk) res.write(chunk); res.ended = true; res.emit('finish'); };
  Object.defineProperty(res, 'text', { get: () => Buffer.concat(res.chunks).toString('utf8') });
  server.emit('request', req, res);
  return { req, res };
}

async function request(path, options = {}) {
  const { res } = rawRequest(path, options);
  await new Promise((resolve, reject) => {
    if (res.ended) return resolve();
    const t = setTimeout(() => reject(new Error(`request ${path} timeout`)), 5000);
    res.once('finish', () => { clearTimeout(t); resolve(); });
  });
  const type = String(res.headers['content-type'] || '');
  let data = null;
  if (type.includes('json') && res.text) data = JSON.parse(res.text);
  return { status: res.status, data, text: res.text, body: Buffer.concat(res.chunks), headers: res.headers, cookie: res.headers['set-cookie']?.split(';')[0] };
}

async function person(name) {
  const cookie = (await request('/auth/demo', { method: 'POST', data: { name } })).cookie;
  const me = await request('/api/me', { cookie });
  return { cookie, id: me.data.user.id, name };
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

async function joinCalendar(calendarId, ownerCookie, who, role = 'editor') {
  const invite = await request(`/api/calendars/${calendarId}/invites`, { cookie: ownerCookie, method: 'POST', data: { role } });
  assert.equal(invite.status, 200);
  const joined = await request(`/api${new URL(invite.data.url).pathname}`, { cookie: who.cookie, method: 'POST', data: {} });
  assert.equal(joined.status, 200);
}

// Team workspace "Crew" with: admin (calendar owner), member (calendar editor), viewer (member,
// calendar viewer), guest (guest, calendar editor), wsAdmin (second workspace admin, not on the
// calendar) and an outsider.
async function teamSetup() {
  const admin = await person('관리자');
  const member = await person('Park Editor');
  const viewer = await person('Viewer Lee');
  const guest = await person('Guest Kim');
  const wsAdmin = await person('Other Admin');
  const outsider = await person('Outsider');
  const ws = (await request('/api/workspaces', { cookie: admin.cookie, method: 'POST', data: { name: 'Crew Builders' } })).data;
  for (const [who, role] of [[member, 'member'], [viewer, 'member'], [guest, 'guest'], [wsAdmin, 'admin']]) {
    const invite = await request(`/api/workspaces/${ws.id}/invites`, { cookie: admin.cookie, method: 'POST', data: { role } });
    assert.equal((await request(`/api/workspace-invites/${invite.data.token}`, { cookie: who.cookie, method: 'POST', data: {} })).status, 200);
  }
  const cal = await request('/api/calendars', { cookie: admin.cookie, method: 'POST', data: { name: 'Site schedule', workspace_id: ws.id } });
  assert.equal(cal.status, 201);
  const calendarId = cal.data.id;
  await joinCalendar(calendarId, admin.cookie, member, 'editor');
  await joinCalendar(calendarId, admin.cookie, viewer, 'viewer');
  await joinCalendar(calendarId, admin.cookie, guest, 'editor');
  return { admin, member, viewer, guest, wsAdmin, outsider, ws, calendarId };
}

let eventSeq = 0;
async function addEvent(calendarId, { title, start, end, assignee = null, location = '', notes = '', cancelled = false, allDay = false }) {
  const id = `ev-${++eventSeq}-${Date.now()}`;
  await db.query(
    `INSERT INTO events(id, calendar_id, title, start, "end", color, notes, location, assignee_id, is_cancelled, all_day)
     VALUES($1, $2, $3, $4, $5, 'blue', $6, $7, $8, $9, $10)`,
    [id, calendarId, title, start, end, notes, location, assignee, cancelled, allDay]
  );
  return id;
}

const tokenOf = url => new URL(url).pathname.split('/')[2];

// ---------------------------------------------------------------------------
// Unit tests (no database)

test('canManageShareLinks: owners and editors manage, plus team workspace admins; viewers and guests never', () => {
  assert.equal(canManageShareLinks({ workspaceKind: 'personal', calendarRole: 'owner' }), true);
  assert.equal(canManageShareLinks({ workspaceKind: 'personal', calendarRole: 'editor' }), true);
  assert.equal(canManageShareLinks({ workspaceKind: 'personal', calendarRole: 'viewer' }), false);
  assert.equal(canManageShareLinks({ workspaceKind: 'personal', calendarRole: null, workspaceRole: 'admin' }), false);
  assert.equal(canManageShareLinks({ workspaceKind: 'team', calendarRole: 'owner', workspaceRole: 'admin' }), true);
  assert.equal(canManageShareLinks({ workspaceKind: 'team', calendarRole: 'editor', workspaceRole: 'member' }), true);
  assert.equal(canManageShareLinks({ workspaceKind: 'team', calendarRole: 'viewer', workspaceRole: 'member' }), false);
  assert.equal(canManageShareLinks({ workspaceKind: 'team', calendarRole: 'editor', workspaceRole: 'guest' }), false);
  assert.equal(canManageShareLinks({ workspaceKind: 'team', calendarRole: null, workspaceRole: 'admin' }), true);
  assert.equal(canManageShareLinks({ workspaceKind: 'team', calendarRole: 'editor', workspaceRole: null }), false);
});

test('normalizeLinkInput validates label, assignees, date range and expiry', () => {
  const memberIds = new Set(['u1', 'u2']);
  const now = Date.parse('2026-12-08T00:00:00Z');
  assert.deepEqual(normalizeLinkInput({ label: ' Kim family ' }, { memberIds, now }), {
    label: 'Kim family', filter_mode: 'all', assignee_ids: [], show_details: false, range_start: null, range_end: null, expires_at: null
  });
  assert.throws(() => normalizeLinkInput({ label: '' }, { memberIds, now }), /링크 이름/);
  assert.throws(() => normalizeLinkInput({ label: 'x'.repeat(81) }, { memberIds, now }), /링크 이름/);
  assert.throws(() => normalizeLinkInput({ label: 'a', filter_mode: 'assignees', assignee_ids: [] }, { memberIds, now }), /담당자를 한 명 이상/);
  assert.throws(() => normalizeLinkInput({ label: 'a', filter_mode: 'assignees', assignee_ids: ['stranger'] }, { memberIds, now }), /멤버여야/);
  assert.throws(() => normalizeLinkInput({ label: 'a', filter_mode: 'everything' }, { memberIds, now }), /범위/);
  assert.throws(() => normalizeLinkInput({ label: 'a', range_start: '2026-12-10', range_end: '2026-12-01' }, { memberIds, now }), /날짜 범위/);
  assert.throws(() => normalizeLinkInput({ label: 'a', range_start: '2026-02-30' }, { memberIds, now }), /날짜 범위/);
  assert.throws(() => normalizeLinkInput({ label: 'a', expires_at: '2026-12-07T00:00:00Z' }, { memberIds, now }), /현재 이후/);
  const ok = normalizeLinkInput({ label: 'Site 12', filter_mode: 'assignees', assignee_ids: ['u1', 'u1'], show_details: true, range_start: '2026-12-01', range_end: '2027-01-31', expires_at: '2027-01-01T00:00:00Z' }, { memberIds, now });
  assert.deepEqual(ok.assignee_ids, ['u1']);
  assert.equal(ok.show_details, true);
  assert.equal(ok.expires_at, '2027-01-01T00:00:00.000Z');
  // Partial update keeps unspecified fields out of the patch.
  assert.deepEqual(normalizeLinkInput({ show_details: true }, { memberIds, now, current: { label: 'x', filter_mode: 'all', assignee_ids: [] } }), { show_details: true });
});

test('monthWindow clamps to the link date range and bounds navigation', () => {
  const open = monthWindow({}, null, '2026-12-08');
  assert.deepEqual(open, { month: '2026-12', from: '2026-12-01', toExclusive: '2027-01-01', prev: '2026-11', next: '2027-01' });
  const ranged = { range_start: '2026-12-10', range_end: '2027-01-05' };
  assert.deepEqual(monthWindow(ranged, '2026-10', '2026-12-08'), { month: '2026-12', from: '2026-12-10', toExclusive: '2027-01-01', prev: null, next: '2027-01' });
  assert.deepEqual(monthWindow(ranged, '2027-01', '2026-12-08'), { month: '2027-01', from: '2027-01-01', toExclusive: '2027-01-06', prev: '2026-12', next: null });
  assert.equal(monthWindow(ranged, '2027-13', '2026-12-08').month, '2026-12');
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a1c1b6c50000000049454e44ae426082', 'hex');

test('logo validation accepts small raster images only and requires matching bytes', () => {
  const ok = parseLogoDataUrl(`data:image/png;base64,${PNG.toString('base64')}`);
  assert.equal(ok.type, 'image/png');
  assert.equal(ok.data.length, PNG.length);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.throws(() => parseLogoDataUrl(`data:image/svg+xml;base64,${svg.toString('base64')}`), /PNG, JPEG, WebP 또는 GIF/);
  // Declared PNG but HTML bytes.
  assert.throws(() => parseLogoDataUrl(`data:image/png;base64,${Buffer.from('<html>hi</html>').toString('base64')}`), /PNG, JPEG, WebP 또는 GIF/);
  // Declared JPEG but PNG bytes.
  assert.throws(() => parseLogoDataUrl(`data:image/jpeg;base64,${PNG.toString('base64')}`), /PNG, JPEG, WebP 또는 GIF/);
  const big = Buffer.concat([PNG, Buffer.alloc(256 * 1024)]);
  assert.throws(() => parseLogoDataUrl(`data:image/png;base64,${big.toString('base64')}`), err => err.status === 413);
  assert.throws(() => parseLogoDataUrl('not a data url'), /PNG/);
  assert.equal(validateLogoUrl('https://cdn.example.com/logo.png'), 'https://cdn.example.com/logo.png');
  for (const bad of ['http://cdn.example.com/logo.png', 'javascript:alert(1)', 'https://user:pw@example.com/x.png', 'https://localhost/x.png', `https://e.com/${'a'.repeat(500)}`, 42]) {
    assert.throws(() => validateLogoUrl(bad), /https:\/\//, String(bad));
  }
});

test('rendered page escapes event text and shows assignee names only for multi-assignee links', () => {
  const window = { month: '2026-12', from: '2026-12-01', toExclusive: '2027-01-01', prev: null, next: null };
  const link = { token: 'a'.repeat(24), label: '<b>Kim</b>', filter_mode: 'assignees', assignee_ids: ['u1', 'u2'], show_details: false, workspace_kind: 'team', workspace_name: 'Crew & Co' };
  const events = [{ id: 'e1', title: '<img src=x onerror=alert(1)>', start: '2026-12-08T09:00', end: '2026-12-08T10:00', all_day: false, color: 'blue', assignee_id: 'u1' }];
  const html = renderCustomerSharePage({ link, events, assigneeNames: new Map([['u1', 'Park']]), window, lang: 'en', origin });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;b&gt;Kim&lt;/b&gt;'));
  assert.ok(html.includes('Crew &amp; Co'));
  assert.match(html, /Assignee: Park/);
  assert.match(html, /Powered by Moa Calendar/);
  assert.ok(!html.includes('Try it first without signing in'), 'team pages drop the big Moa CTA');
  const single = renderEventsSection({ link: { ...link, assignee_ids: ['u1'] }, events, assigneeNames: new Map([['u1', 'Park']]), window, lang: 'en' });
  assert.ok(!single.includes('Park'));
  const personal = renderCustomerSharePage({ link: { ...link, workspace_kind: 'personal', workspace_name: 'Personal' }, events: [], assigneeNames: new Map(), window, lang: 'ko', origin });
  assert.match(personal, /나도 10초 만에 내 일정 링크 만들기/);
  assert.ok(!personal.includes('Personal'));
});

test('share page CSP allows only the configured logo host for images', () => {
  const link = { token: 'a'.repeat(24), workspace_kind: 'team', logo_url: 'https://cdn.example.com/logo.png' };
  const csp = shareLinkCsp(link);
  assert.match(csp, /img-src 'self' data: https:\/\/cdn\.example\.com;/);
  assert.match(csp, /script-src 'self'/);
  assert.match(shareLinkCsp({ ...link, workspace_kind: 'personal' }), /img-src 'self' data:;/);
});

test('pickLanguage prefers query, then saved language, then Accept-Language', () => {
  assert.equal(pickLanguage({ query: 'ja', cookie: 'moa_language=ko' }), 'ja');
  assert.equal(pickLanguage({ cookie: 'x=1; moa_language=ko' }), 'ko');
  assert.equal(pickLanguage({ acceptLanguage: 'ja-JP,ja;q=0.9,en;q=0.8' }), 'ja');
  assert.equal(pickLanguage({ acceptLanguage: 'fr-FR' }), 'en');
});

test('stream hub caps viewers per link and notifies only the matching calendar', () => {
  const hub = createShareStreamHub({ perLink: 2, total: 3 });
  const sink = () => ({ out: '', write(s) { this.out += s; }, end() { this.ended = true; } });
  const a = sink(), b = sink(), c = sink(), d = sink();
  assert.ok(hub.add({ linkId: 'l1', calendarId: 'c1', res: a }));
  assert.ok(hub.add({ linkId: 'l1', calendarId: 'c1', res: b }));
  assert.equal(hub.add({ linkId: 'l1', calendarId: 'c1', res: c }), null);
  assert.ok(hub.add({ linkId: 'l2', calendarId: 'c2', res: c }));
  assert.equal(hub.add({ linkId: 'l3', calendarId: 'c3', res: d }), null);
  hub.notify('c1');
  assert.match(a.out, /event: change/);
  assert.equal(c.out, '');
  hub.closeLink('l1');
  assert.match(a.out, /event: gone/);
  assert.equal(a.ended, true);
  assert.equal(hub.size, 1);
});

test('customer share strings are translated to English and Japanese, and the UI is wired', () => {
  const source = readFileSync(new URL('../customer-shares.mjs', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const keys = new Set();
  for (const m of source.matchAll(/(?:t\(lang, |httpError\(\d+, )'([^']+)'/g)) keys.add(m[1]);
  for (const m of source.matchAll(/(?:heading|body) = [^;]+/g)) for (const s of m[0].matchAll(/'([^']*[가-힣][^']*)'/g)) keys.add(s[1]);
  for (const m of app.matchAll(/tr\('([^']*[가-힣][^']*)'\)/g)) if (/링크|로고|담당자|공유/.test(m[1])) keys.add(m[1]);
  assert.ok(keys.size > 30, `found ${keys.size} strings`);
  for (const key of keys) {
    if (!/[가-힣]/.test(key)) continue;
    assert.ok(english[key], `missing English for ${key}`);
    assert.ok(japanese[key], `missing Japanese for ${key}`);
  }
  assert.match(app, /share-links/);
  assert.match(app, /customer-link-form/);
  assert.match(app, /workspace-logo-form/);
});

// ---------------------------------------------------------------------------
// Live database tests

test('management API: owners, editors and workspace admins manage links; viewers, guests and outsiders cannot', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const { admin, member, viewer, guest, wsAdmin, outsider, calendarId } = await teamSetup();
  const base = `/api/calendars/${calendarId}/share-links`;

  const created = await request(base, { cookie: member.cookie, method: 'POST', data: { label: 'Kim family' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'active');
  assert.equal(created.data.filter_mode, 'all');
  assert.equal(created.data.expires_at, null, 'links do not expire by default');
  assert.match(created.data.url, /^http:\/\/localhost:3199\/s\/[A-Za-z0-9_-]{24}$/);
  assert.match(created.data.webcal_url, /^webcal:\/\/localhost:3199\/s\/.+\/calendar\.ics$/);

  for (const who of [admin, member, wsAdmin]) {
    const list = await request(base, { cookie: who.cookie });
    assert.equal(list.status, 200, who.name);
    assert.equal(list.data.links.length, 1);
  }
  const list = await request(base, { cookie: admin.cookie });
  assert.deepEqual(new Set(list.data.assignees.map(a => a.id)), new Set([admin.id, member.id, viewer.id, guest.id]));
  assert.ok(list.data.assignees.every(a => Object.keys(a).sort().join() === 'id,name'), 'no emails in assignee list');
  assert.equal(list.data.workspace.name, 'Crew Builders');

  const linkId = created.data.id;
  for (const who of [viewer, guest, outsider]) {
    assert.equal((await request(base, { cookie: who.cookie })).status, 403, `${who.name} list`);
    assert.equal((await request(base, { cookie: who.cookie, method: 'POST', data: { label: 'x' } })).status, 403, `${who.name} create`);
    assert.equal((await request(`${base}/${linkId}`, { cookie: who.cookie, method: 'PATCH', data: { label: 'x' } })).status, 403, `${who.name} edit`);
    assert.equal((await request(`${base}/${linkId}/revoke`, { cookie: who.cookie, method: 'POST', data: {} })).status, 403, `${who.name} revoke`);
    assert.equal((await request(`${base}/${linkId}`, { cookie: who.cookie, method: 'DELETE', data: {} })).status, 403, `${who.name} delete`);
  }
  assert.equal((await request(base)).status, 401);

  // Workspace admin who is not on the calendar can edit.
  const edited = await request(`${base}/${linkId}`, { cookie: wsAdmin.cookie, method: 'PATCH', data: { label: 'Kim family (2)', show_details: true } });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.label, 'Kim family (2)');
  assert.equal(edited.data.show_details, true);

  // A link id from another calendar is not reachable through this calendar.
  const other = await request('/api/calendars', { cookie: outsider.cookie, method: 'POST', data: { name: 'Outsider cal' } });
  const foreign = await request(`/api/calendars/${other.data.id}/share-links`, { cookie: outsider.cookie, method: 'POST', data: { label: 'mine' } });
  assert.equal(foreign.status, 201, 'personal calendar owners can create links');
  assert.equal((await request(`${base}/${foreign.data.id}`, { cookie: admin.cookie, method: 'PATCH', data: { label: 'hijack' } })).status, 404);

  // Calendars list exposes the permission so the UI can enable the dialog.
  const cals = await request('/api/calendars', { cookie: viewer.cookie });
  assert.equal(cals.data.find(c => c.id === calendarId).can_share_links, false);
  const calsMember = await request('/api/calendars', { cookie: member.cookie });
  assert.equal(calsMember.data.find(c => c.id === calendarId).can_share_links, true);
  const calsGuest = await request('/api/calendars', { cookie: guest.cookie });
  assert.equal(calsGuest.data.find(c => c.id === calendarId).can_share_links, false);

  const revoked = await request(`${base}/${linkId}/revoke`, { cookie: admin.cookie, method: 'POST', data: {} });
  assert.equal(revoked.data.status, 'revoked');
  assert.equal((await request(`${base}/${linkId}`, { cookie: admin.cookie, method: 'PATCH', data: { label: 'again' } })).status, 409);
  assert.equal((await request(`${base}/${linkId}`, { cookie: admin.cookie, method: 'DELETE', data: {} })).status, 200);
  assert.equal((await request(base, { cookie: admin.cookie })).data.links.length, 0);
});

test('assignee filter shows only chosen assignees\' events and never leaks other events, names or emails', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const { admin, member, viewer, calendarId } = await teamSetup();
  await db.query("UPDATE users SET email = 'secret-park@example.com' WHERE id = $1", [member.id]).catch(() => {});
  await addEvent(calendarId, { title: 'Park pours concrete', start: '2026-12-08T09:00', end: '2026-12-08T11:00', assignee: member.id, location: 'Site 12 gate', notes: 'Bring the code 4471' });
  await addEvent(calendarId, { title: 'Lee internal review', start: '2026-12-08T13:00', end: '2026-12-08T14:00', assignee: viewer.id, location: 'HQ room 3' });
  await addEvent(calendarId, { title: 'Unassigned payroll', start: '2026-12-09T09:00', end: '2026-12-09T10:00' });
  await addEvent(calendarId, { title: 'Park cancelled visit', start: '2026-12-10T09:00', end: '2026-12-10T10:00', assignee: member.id, cancelled: true });
  await addEvent(calendarId, { title: 'Park outside range', start: '2027-03-02T09:00', end: '2027-03-02T10:00', assignee: member.id });
  await addEvent(calendarId, { title: 'Park earlier', start: '2026-11-20T09:00', end: '2026-11-20T10:00', assignee: member.id });
  // Another calendar's event must never appear.
  const other = await request('/api/calendars', { cookie: admin.cookie, method: 'POST', data: { name: 'Private' } });
  await addEvent(other.data.id, { title: 'Other calendar secret', start: '2026-12-08T09:00', end: '2026-12-08T10:00' });

  const base = `/api/calendars/${calendarId}/share-links`;
  const basic = (await request(base, { cookie: admin.cookie, method: 'POST', data: {
    label: 'Site 12', filter_mode: 'assignees', assignee_ids: [member.id], range_start: '2026-12-01', range_end: '2027-02-28'
  } })).data;
  const token = tokenOf(basic.url);

  const page = await request(`/s/${token}?m=2026-12&lang=en`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Park pours concrete/);
  for (const hidden of ['Lee internal review', 'Unassigned payroll', 'Park cancelled visit', 'Park outside range', 'Other calendar secret',
    'Site 12 gate', 'Bring the code 4471', 'HQ room 3', 'secret-park@example.com', 'Viewer Lee', 'Guest Kim', '관리자', 'Site schedule', member.id, viewer.id]) {
    assert.ok(!page.text.includes(hidden), `page leaked ${hidden}`);
  }
  assert.match(page.text, /Crew Builders/);
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);

  // November is before the range: the page clamps to December.
  const clamped = await request(`/s/${token}?m=2026-11`);
  assert.ok(!clamped.text.includes('Park earlier'));
  assert.match(clamped.text, /Park pours concrete/);

  const fragment = await request(`/s/${token}/events?m=2026-12`);
  assert.equal(fragment.status, 200);
  assert.match(fragment.text, /^<div id="cs-events"/);
  assert.ok(!fragment.text.includes('Lee internal review'));

  const ics = await request(`/s/${token}/calendar.ics`);
  assert.equal(ics.status, 200);
  assert.match(ics.headers['content-type'], /text\/calendar/);
  assert.match(ics.text, /SUMMARY:Park pours concrete/);
  for (const hidden of ['Lee internal review', 'Unassigned payroll', 'Park cancelled visit', 'Park outside range', 'Park earlier', 'Site 12 gate', 'Bring the code', 'Other calendar secret']) {
    assert.ok(!ics.text.includes(hidden), `ics leaked ${hidden}`);
  }
  assert.ok(!/LOCATION:|DESCRIPTION:|CATEGORIES:/.test(ics.text));

  // With details on, location and notes appear for the visible event only.
  await request(`${base}/${basic.id}`, { cookie: admin.cookie, method: 'PATCH', data: { show_details: true } });
  const detailed = await request(`/s/${token}?m=2026-12`);
  assert.match(detailed.text, /Site 12 gate/);
  assert.match(detailed.text, /Bring the code 4471/);
  assert.ok(!detailed.text.includes('HQ room 3'));
  const detailedIcs = await request(`/s/${token}/calendar.ics`);
  assert.match(detailedIcs.text, /LOCATION:Site 12 gate/);

  // Two assignees: names of chosen assignees appear, others never.
  const both = (await request(base, { cookie: admin.cookie, method: 'POST', data: { label: 'Two crews', filter_mode: 'assignees', assignee_ids: [member.id, viewer.id] } })).data;
  const bothPage = await request(`/s/${tokenOf(both.url)}?m=2026-12&lang=en`);
  assert.match(bothPage.text, /Park Editor/);
  assert.match(bothPage.text, /Lee internal review/);
  assert.ok(!bothPage.text.includes('Unassigned payroll'));
  assert.ok(!bothPage.text.includes('Guest Kim'));

  // "All events" shows the calendar's events but no member names.
  const all = (await request(base, { cookie: admin.cookie, method: 'POST', data: { label: 'Everything' } })).data;
  const allPage = await request(`/s/${tokenOf(all.url)}?m=2026-12&lang=en`);
  for (const title of ['Park pours concrete', 'Lee internal review', 'Unassigned payroll']) assert.match(allPage.text, new RegExp(title));
  for (const name of ['Park Editor', 'Viewer Lee', 'Other calendar secret', 'Park cancelled visit']) assert.ok(!allPage.text.includes(name), `all-events page leaked ${name}`);

  // An assignee who leaves the calendar disappears from the link along with their events' assignment.
  await db.query('DELETE FROM members WHERE calendar_id = $1 AND user_id = $2', [calendarId, viewer.id]);
  const afterLeave = await request(`/s/${tokenOf(both.url)}?m=2026-12&lang=en`);
  assert.ok(!afterLeave.text.includes('Lee internal review'));
  assert.ok(!afterLeave.text.includes('Viewer Lee'));
});

test('revoked links return 410, expired links 410, unknown links 404, and views are counted', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const owner = await person('Solo Owner');
  const cal = await request('/api/calendars', { cookie: owner.cookie, method: 'POST', data: { name: 'Lessons' } });
  const calendarId = cal.data.id;
  await addEvent(calendarId, { title: 'Piano lesson', start: '2026-12-08T15:00', end: '2026-12-08T16:00' });
  const base = `/api/calendars/${calendarId}/share-links`;
  const link = (await request(base, { cookie: owner.cookie, method: 'POST', data: { label: 'Kim family', expires_at: new Date(Date.now() + 3600_000).toISOString() } })).data;
  const token = tokenOf(link.url);

  const ok = await request(`/s/${token}?m=2026-12&lang=ko`);
  assert.equal(ok.status, 200);
  assert.match(ok.text, /Piano lesson/);
  assert.match(ok.text, /나도 10초 만에 내 일정 링크 만들기/, 'personal calendars keep the Moa CTA');
  await new Promise(resolve => setTimeout(resolve, 50));
  const listed = (await request(base, { cookie: owner.cookie })).data.links[0];
  assert.equal(listed.view_count, 1);

  // Expire it in the database.
  await db.query("UPDATE calendar_share_links SET expires_at = now() - interval '1 minute' WHERE id = $1", [link.id]);
  for (const path of [`/s/${token}`, `/s/${token}/calendar.ics`, `/s/${token}/events`, `/s/${token}/stream`]) {
    const res = await request(path);
    assert.equal(res.status, 410, path);
    assert.ok(!res.text.includes('Piano lesson'), path);
  }
  assert.equal((await request(base, { cookie: owner.cookie })).data.links[0].status, 'expired');

  // Extend, then revoke.
  await request(`${base}/${link.id}`, { cookie: owner.cookie, method: 'PATCH', data: { expires_at: null } });
  assert.equal((await request(`/s/${token}`)).status, 200);
  await request(`${base}/${link.id}/revoke`, { cookie: owner.cookie, method: 'POST', data: {} });
  for (const path of [`/s/${token}`, `/s/${token}/calendar.ics`, `/s/${token}/events`]) {
    const res = await request(path);
    assert.equal(res.status, 410, path);
    assert.ok(!res.text.includes('Piano lesson'), path);
  }
  const gonePage = await request(`/s/${token}?lang=en`);
  assert.match(gonePage.text, /This schedule is no longer shared/);

  const del = await request(`${base}/${link.id}`, { cookie: owner.cookie, method: 'DELETE', data: {} });
  assert.equal(del.status, 200, JSON.stringify(del.data));
  const missing = await request(`/s/${token}`);
  assert.equal(missing.status, 404, missing.text.slice(0, 300));
  assert.equal((await request(`/s/${'Z'.repeat(24)}`)).status, 404);
  assert.equal((await request(`/s/${'Z'.repeat(24)}/calendar.ics`)).status, 404);

  // Deleting the calendar takes its links with it.
  const link2 = (await request(base, { cookie: owner.cookie, method: 'POST', data: { label: 'later' } })).data;
  await db.query("UPDATE calendars SET status = 'DELETED' WHERE id = $1", [calendarId]).catch(() => db.query('DELETE FROM calendars WHERE id = $1', [calendarId]));
  assert.equal((await request(`/s/${tokenOf(link2.url)}`)).status, 404);
});

test('live stream notifies on calendar changes and closes when the link is revoked', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const owner = await person('Live Owner');
  const cal = await request('/api/calendars', { cookie: owner.cookie, method: 'POST', data: { name: 'Live' } });
  const calendarId = cal.data.id;
  const base = `/api/calendars/${calendarId}/share-links`;
  const link = (await request(base, { cookie: owner.cookie, method: 'POST', data: { label: 'Live link' } })).data;
  const token = tokenOf(link.url);

  const { res, req } = rawRequest(`/s/${token}/stream`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'text/event-stream');
  assert.match(res.text, /retry: 10000/);

  const created = await request(`/api/calendars/${calendarId}/events`, { cookie: owner.cookie, method: 'POST', data: { title: 'New slot', start: '2026-12-11T10:00', end: '2026-12-11T11:00', color: 'sage', notes: '' } });
  assert.ok([200, 201].includes(created.status), JSON.stringify(created.data));
  assert.match(res.text, /event: change/);

  await request(`${base}/${link.id}/revoke`, { cookie: owner.cookie, method: 'POST', data: {} });
  assert.match(res.text, /event: gone/);
  assert.equal(res.ended, true);
  req.emit('close');
});

test('workspace logo: admins upload or link a validated logo, members cannot, and share pages show it', async t => {
  if (!dbAvailable) return t.skip('Database unavailable');
  const { admin, member, guest, calendarId, ws } = await teamSetup();
  const logoPath = `/api/workspaces/${ws.id}/logo`;
  const dataUrl = `data:image/png;base64,${PNG.toString('base64')}`;

  assert.equal((await request(logoPath, { cookie: member.cookie, method: 'PUT', data: { data_url: dataUrl } })).status, 403);
  assert.equal((await request(logoPath, { cookie: guest.cookie, method: 'PUT', data: { data_url: dataUrl } })).status, 403);
  const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`;
  assert.equal((await request(logoPath, { cookie: admin.cookie, method: 'PUT', data: { data_url: svg } })).status, 400);
  const tooBig = `data:image/png;base64,${Buffer.concat([PNG, Buffer.alloc(300 * 1024)]).toString('base64')}`;
  assert.equal((await request(logoPath, { cookie: admin.cookie, method: 'PUT', data: { data_url: tooBig } })).status, 413);
  assert.equal((await request(logoPath, { cookie: admin.cookie, method: 'PUT', data: { url: 'http://insecure.example.com/x.png' } })).status, 400);

  const saved = await request(logoPath, { cookie: admin.cookie, method: 'PUT', data: { data_url: dataUrl } });
  assert.equal(saved.status, 200);
  const detail = await request(`/api/workspaces/${ws.id}`, { cookie: member.cookie });
  assert.equal(detail.data.logo.kind, 'upload');
  const preview = await request(logoPath, { cookie: member.cookie });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers['content-type'], 'image/png');
  assert.ok(preview.body.equals(PNG));

  const link = (await request(`/api/calendars/${calendarId}/share-links`, { cookie: admin.cookie, method: 'POST', data: { label: 'Branded' } })).data;
  const token = tokenOf(link.url);
  const page = await request(`/s/${token}`);
  assert.match(page.text, new RegExp(`<img src="/s/${token}/logo\\?v=\\d+"`));
  const logo = await request(`/s/${token}/logo`);
  assert.equal(logo.status, 200);
  assert.equal(logo.headers['content-type'], 'image/png');
  assert.match(logo.headers['content-security-policy'], /sandbox/);
  assert.ok(logo.body.equals(PNG));

  const byUrl = await request(logoPath, { cookie: admin.cookie, method: 'PUT', data: { url: 'https://cdn.example.com/crew.png' } });
  assert.equal(byUrl.status, 200);
  const urlPage = await request(`/s/${token}`);
  assert.match(urlPage.text, /<img src="https:\/\/cdn\.example\.com\/crew\.png"/);
  assert.match(urlPage.headers['content-security-policy'], /img-src 'self' data: https:\/\/cdn\.example\.com/);
  assert.equal((await request(`/s/${token}/logo`)).status, 404);

  assert.equal((await request(logoPath, { cookie: admin.cookie, method: 'DELETE', data: {} })).status, 200);
  assert.ok(!(await request(`/s/${token}`)).text.includes('<img'));

  // Personal workspaces cannot set a logo.
  const personal = (await request('/api/workspaces', { cookie: admin.cookie })).data.find(w => w.kind === 'personal');
  assert.equal((await request(`/api/workspaces/${personal.id}/logo`, { cookie: admin.cookie, method: 'PUT', data: { data_url: dataUrl } })).status, 400);
});
