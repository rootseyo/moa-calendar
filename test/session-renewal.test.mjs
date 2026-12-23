import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import { SESSION_TTL_MS, SESSION_TTL_SECONDS, shouldRenewSession } from '../session-policy.mjs';

const origin = 'https://calendar.example';
process.env.APP_URL = origin;
// Never connected: db.query is replaced with an in-memory PGlite below.
process.env.DATABASE_URL = 'postgres://postgres@localhost:1/pglite_placeholder';

const { handleRequest, db } = await import('../server.mjs');
const DAY = 24 * 60 * 60 * 1000;
const hash = value => createHash('sha256').update(value).digest('hex');
let pg;

async function request(path, { token, method = 'GET', data } = {}) {
  const req = Readable.from(data ? [JSON.stringify(data)] : []);
  Object.assign(req, { method, url: path, headers: { origin, ...(token ? { cookie: `session=${token}` } : {}) } });
  const res = new EventEmitter();
  Object.assign(res, { headers: {}, status: 200, text: '' });
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (status, headers = {}) => { res.status = status; res.headersSent = true; for (const [k, v] of Object.entries(headers)) res.setHeader(k, v); };
  res.end = chunk => { res.text += chunk || ''; };
  await handleRequest(req, res);
  return { status: res.status, data: JSON.parse(res.text), setCookie: res.headers['set-cookie'] };
}
const addSession = (token, expires) => pg.query('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [hash(token), 'u1', expires]);
const expiryOf = async token => Number((await pg.query('SELECT expires FROM sessions WHERE token=$1', [hash(token)])).rows[0]?.expires);

before(async () => {
  pg = new PGlite();
  const dir = new URL('../db/', import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
  db.query = async (sql, values) => { const r = await pg.query(sql, values); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
  await pg.query("INSERT INTO users(id,name) VALUES('u1','Tester')");
});
beforeEach(() => pg.query('DELETE FROM sessions'));
after(async () => { await pg.close(); await db.end(); });

test('sessions renew at most once a day and never after expiry', () => {
  const now = Date.now();
  assert.equal(shouldRenewSession(now + SESSION_TTL_MS, now), false);
  assert.equal(shouldRenewSession(now + SESSION_TTL_MS - DAY + 1, now), false);
  assert.equal(shouldRenewSession(now + SESSION_TTL_MS - DAY, now), true);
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
