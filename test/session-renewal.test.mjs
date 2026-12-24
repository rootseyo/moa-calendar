import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { SESSION_TTL_MS, SESSION_TTL_SECONDS, SESSION_RENEW_INTERVAL_MS, shouldRenewSession } from '../session-policy.mjs';

const origin = 'https://calendar.example';
process.env.APP_URL = origin;
// Never connected: db.query is replaced with an in-memory PGlite below.
process.env.DATABASE_URL = 'postgres://postgres@localhost:1/pglite_placeholder';

const { handleRequest, db } = await import('../server.mjs');
const DAY = 24 * 60 * 60 * 1000;
const hash = value => createHash('sha256').update(value).digest('hex');
let pg;

async function request(path, { token, method = 'GET', data, agent } = {}) {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  Object.assign(req, { method, url: path, headers: { origin, ...(token ? { cookie: `session=${token}` } : {}), ...(agent ? { 'user-agent': agent } : {}) } });
  const res = new EventEmitter();
  Object.assign(res, { headers: {}, status: 200, text: '' });
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (status, headers = {}) => { res.status = status; res.headersSent = true; for (const [k, v] of Object.entries(headers)) res.setHeader(k, v); };
  res.end = chunk => { res.text += chunk || ''; };
  await handleRequest(req, res);
  return { status: res.status, data: JSON.parse(res.text), setCookie: res.headers['set-cookie'] };
}
const addSession = (token, expires, userId = 'u1') => pg.query('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [hash(token), userId, expires]);
const expiryOf = async token => Number((await pg.query('SELECT expires FROM sessions WHERE token=$1', [hash(token)])).rows[0]?.expires);

before(async () => {
  pg = new PGlite();
  const dir = new URL('../db/', import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
  db.query = async (sql, values) => { const r = await pg.query(sql, values); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
  // PGlite has a single connection, so transactions share it.
  db.connect = async () => ({ query: db.query, release() {} });
  await pg.query("INSERT INTO users(id,name) VALUES('u1','Tester'),('u2','Other')");
});
beforeEach(() => pg.exec('DELETE FROM sessions; DELETE FROM push_subscriptions'));
after(async () => { await pg.close(); await db.end(); });

test('sessions renew at most once per interval and never after expiry', () => {
  const now = Date.now();
  assert.equal(shouldRenewSession(now + SESSION_TTL_MS, now), false);
  assert.equal(shouldRenewSession(now + SESSION_TTL_MS - SESSION_RENEW_INTERVAL_MS + 1, now), false);
  assert.equal(shouldRenewSession(now + SESSION_TTL_MS - SESSION_RENEW_INTERVAL_MS, now), true);
  assert.equal(shouldRenewSession(String(now + 1000), now), true);
  assert.equal(shouldRenewSession(now, now), false);
});

test('an existing 7-day session is extended on the next API request, then left alone', async () => {
  await addSession('old', Date.now() + 2 * DAY);
  const first = await request('/api/me', { token: 'old' });
  assert.equal(first.data.user.id, 'u1');
  assert.equal(first.setCookie, `session=old; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}; Secure`);
  const renewed = await expiryOf('old');
  assert.ok(Math.abs(renewed - (Date.now() + SESSION_TTL_MS)) < 60_000);
  const second = await request('/api/me', { token: 'old' });
  assert.equal(second.setCookie, undefined);
  assert.equal(await expiryOf('old'), renewed);
});

test('expired and unknown sessions are not revived', async () => {
  const expires = Date.now() - 1000;
  await addSession('expired', expires);
  for (const token of ['expired', 'unknown']) {
    const res = await request('/api/me', { token });
    assert.equal(res.data.user, null);
    assert.equal(res.setCookie, undefined);
  }
  assert.equal(await expiryOf('expired'), expires);
});

test('suspended accounts are not renewed', async () => {
  const expires = Date.now() + 2 * DAY;
  await addSession('suspended', expires);
  await pg.query("UPDATE users SET status='SUSPENDED' WHERE id='u1'");
  try {
    const res = await request('/api/me', { token: 'suspended' });
    assert.equal(res.status, 403);
    assert.equal(res.setCookie, undefined);
    assert.equal(await expiryOf('suspended'), expires);
  } finally { await pg.query("UPDATE users SET status='ACTIVE' WHERE id='u1'"); }
});

test('login issues a full-length session and logout still ends it', async () => {
  const { hashPassword } = await import('../local-auth.mjs');
  const password = 'session-test-only-pw';
  await pg.query('INSERT INTO local_accounts(user_id,email,password_hash,terms_accepted_at) VALUES($1,$2,$3,now())', ['u1', 'tester@example.com', await hashPassword(password)]);
  const login = await request('/auth/email/login', { method: 'POST', data: { email: 'tester@example.com', password } });
  assert.equal(login.status, 200);
  assert.match(login.setCookie, new RegExp(`Max-Age=${SESSION_TTL_SECONDS};`));
  const token = login.setCookie.match(/^session=([^;]+)/)[1];
  assert.ok(await expiryOf(token) > Date.now() + SESSION_TTL_MS - 60_000);
  const logout = await request('/auth/logout', { token, method: 'POST', data: {} });
  assert.match(logout.setCookie, /^session=;.*Max-Age=0/);
  assert.equal((await request('/api/me', { token })).data.user, null);
});

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1';
const subscription = name => ({ endpoint: `https://push.example/${name}`, keys: { p256dh: 'key', auth: 'auth' } });
const endpoints = async () => (await pg.query('SELECT endpoint FROM push_subscriptions ORDER BY endpoint')).rows.map(r => r.endpoint.split('/').pop());
const live = () => Date.now() + SESSION_TTL_MS;

test('device list shows only my active sessions, current first, without exposing cookie values', async () => {
  await addSession('mac', live()); await addSession('phone', live());
  await addSession('stale', Date.now() - 1); await addSession('theirs', live(), 'u2');
  await request('/api/me', { token: 'phone', agent: SAFARI_IPHONE });
  // The widget's HTTP client must not replace the browser's device info.
  await pg.query('UPDATE sessions SET last_used_at=NULL WHERE token=$1', [hash('phone')]);
  await request('/api/me', { token: 'phone', agent: 'Dalvik/2.1.0 (Linux; U; Android 16)' });
  const { status, data } = await request('/api/me/sessions', { token: 'mac', agent: CHROME_MAC });
  assert.equal(status, 200);
  assert.deepEqual(data.map(d => [d.id, d.os, d.browser, d.is_current]), [
    [hash('mac'), 'macOS', 'Chrome', true], [hash('phone'), 'iPhone', 'Safari', false],
  ]);
  assert.ok(data.every(d => d.last_used_at && d.created_at));
  assert.equal((await request('/api/me/sessions')).status, 401);
});

test('signing out one device ends only that session and its push notifications', async () => {
  for (const name of ['mac', 'phone', 'tablet']) {
    await addSession(name, live());
    await request('/api/push/subscribe', { token: name, method: 'POST', data: { subscription: subscription(name) } });
  }
  const res = await request(`/api/me/sessions/${hash('phone')}`, { token: 'mac', method: 'DELETE', data: {} });
  assert.deepEqual(res.data, { ok: true, ended: 1 });
  assert.equal((await request('/api/me', { token: 'phone' })).data.user, null);
  assert.equal((await request('/api/me', { token: 'tablet' })).data.user.id, 'u1');
  assert.deepEqual(await endpoints(), ['mac', 'tablet']);
});

test('another account\'s session and the current session cannot be ended through the device list', async () => {
  await addSession('mac', live()); await addSession('theirs', live(), 'u2');
  await request('/api/push/subscribe', { token: 'theirs', method: 'POST', data: { subscription: subscription('theirs') } });
  const other = await request(`/api/me/sessions/${hash('theirs')}`, { token: 'mac', method: 'DELETE', data: {} });
  assert.equal(other.data.ended, 0);
  assert.equal((await request('/api/me', { token: 'theirs' })).data.user.id, 'u2');
  assert.equal((await request(`/api/me/sessions/${hash('mac')}`, { token: 'mac', method: 'DELETE', data: {} })).status, 400);
  assert.equal((await request('/api/me', { token: 'mac' })).data.user.id, 'u1');
  assert.deepEqual(await endpoints(), ['theirs']);
});

test('signing out all other devices keeps this one and other accounts, and drops unidentified push subscriptions', async () => {
  await addSession('mac', live()); await addSession('phone', live()); await addSession('theirs', live(), 'u2');
  for (const name of ['mac', 'phone', 'theirs', 'legacy']) {
    await request('/api/push/subscribe', { token: name === 'legacy' ? 'mac' : name, method: 'POST', data: { subscription: subscription(name) } });
  }
  await pg.query("UPDATE push_subscriptions SET session_token=NULL WHERE endpoint LIKE '%/legacy'");
  const res = await request('/api/me/sessions', { token: 'mac', method: 'DELETE', data: {} });
  assert.equal(res.data.ended, 1);
  assert.equal((await request('/api/me', { token: 'phone' })).data.user, null);
  assert.equal((await request('/api/me', { token: 'mac' })).data.user.id, 'u1');
  assert.equal((await request('/api/me', { token: 'theirs' })).data.user.id, 'u2');
  assert.deepEqual(await endpoints(), ['mac', 'theirs']);
});

test('push link adopts my subscription, never someone else\'s, and reports removed ones', async () => {
  await addSession('mac', live()); await addSession('theirs', live(), 'u2');
  await request('/api/push/subscribe', { token: 'mac', method: 'POST', data: { subscription: subscription('mac') } });
  await pg.query('UPDATE push_subscriptions SET session_token=NULL');
  const link = (token, name) => request('/api/push/link', { token, method: 'POST', data: { endpoint: subscription(name).endpoint } });
  const row = async () => (await pg.query('SELECT user_id, session_token FROM push_subscriptions')).rows[0];
  assert.deepEqual((await link('theirs', 'mac')).data, { registered: true });
  assert.deepEqual(await row(), { user_id: 'u1', session_token: null });
  assert.deepEqual((await link('mac', 'mac')).data, { registered: true });
  assert.deepEqual(await row(), { user_id: 'u1', session_token: hash('mac') });
  assert.deepEqual((await link('mac', 'gone')).data, { registered: false });
});

test('expired sessions are cleaned up', async () => {
  const { deleteExpiredSessions } = await import('../login-sessions.mjs');
  await addSession('stale', Date.now() - 1); await addSession('mac', live());
  assert.equal(await deleteExpiredSessions({ run: (sql, ...values) => db.query(sql, values) }), 1);
  assert.ok(await expiryOf('mac'));
});

test('device rows are localized and escape browser-provided text', async () => {
  const { loginDeviceCopy, renderLoginDevices, deviceName } = await import('../public/login-devices.js');
  for (const lang of ['en', 'ja']) assert.deepEqual(Object.keys(loginDeviceCopy[lang]), Object.keys(loginDeviceCopy.ko));
  assert.equal(deviceName({ os: 'Android', browser: '삼성 인터넷' }, 'en'), 'Android · Samsung Internet');
  assert.equal(deviceName({ os: '', browser: '' }, 'ko'), '확인되지 않은 기기');
  const esc = value => String(value).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
  const options = { locale: 'ko', esc, formatTime: () => 'time' };
  const current = { id: 'a', os: 'macOS', browser: 'Chrome', is_current: true, created_at: 1 };
  assert.doesNotMatch(renderLoginDevices([current], options), /data-login-device-end/);
  const html = renderLoginDevices([current, { ...current, id: 'b', os: '<img>', is_current: false }], options);
  assert.match(html, /data-login-device-end="b"/);
  assert.match(html, /data-login-device-end-others/);
  assert.doesNotMatch(html, /<img>/);
});
