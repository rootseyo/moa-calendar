import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { addressKey, clientAddress } from '../client-address.mjs';
import { createAttemptLimiter, LIMITS } from '../login-limit.mjs';
import { hashPassword } from '../local-auth.mjs';

const origin = 'https://calendar.example';
process.env.APP_URL = origin;
// Never connected: db.query is replaced with an in-memory PGlite below.
process.env.DATABASE_URL = 'postgres://postgres@localhost:1/pglite_placeholder';
const { handleRequest, db } = await import('../server.mjs');
const password = 'Correct-horse-1';
let pg;
async function post(path, data, address) {
 const req = Readable.from([JSON.stringify(data)]);
 Object.assign(req, { method: 'POST', url: path, headers: { origin, 'cf-connecting-ip': address } });
 const res = { status: 200, text: '', setHeader() {}, writeHead(status) { this.status = status; this.headersSent = true; }, end(c) { this.text += c || ''; } };
 await handleRequest(req, res);
 return res.status;
}
const login = (email, secret, address) => post('/auth/email/login', { email, password: secret }, address);

before(async () => {
 pg = new PGlite();
 const dir = new URL('../db/', import.meta.url);
 for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
 db.query = async (sql, values) => { const r = await pg.query(sql, values); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
 db.connect = async () => ({ query: db.query, release() {} });
 for (const id of ['amy', 'bob']) {
  await pg.query('INSERT INTO users(id,name) VALUES($1,$1)', [id]);
  await pg.query('INSERT INTO local_accounts(user_id,email,password_hash,terms_accepted_at) VALUES($1,$2,$3,now())', [id, `${id}@example.com`, await hashPassword(password)]);
 }
});
after(async () => { await pg.close(); await db.end(); });

test('guessing from one place does not lock the owner out elsewhere', async () => {
 // Sent together: counting must happen before the slow password check.
 const results = await Promise.all(Array.from({ length: 12 }, () => login('amy@example.com', 'wrong', '203.0.113.5')));
 assert.deepEqual([results.filter(s => s === 401).length, results.filter(s => s === 429).length], [LIMITS.loginPair, 12 - LIMITS.loginPair]);
 assert.equal(await login('amy@example.com', password, '203.0.113.5'), 429);
 assert.equal(await login('amy@example.com', password, '198.51.100.7'), 200);
 assert.equal(await login('bob@example.com', password, '203.0.113.5'), 200);
});

test('signing up with or resetting an address does not block its sign-in', async () => {
 const signUp = { email: 'bob@example.com', password: 'Another-pass-1', name: 'x', acceptedTerms: true };
 for (let i = 0; i < 10; i++) assert.equal(await post('/auth/email/register', signUp, '203.0.113.9'), 409);
 assert.equal(await login('bob@example.com', password, '203.0.113.9'), 200);
});

test('successful sign-ins are not counted', async () => {
 for (let i = 0; i < LIMITS.loginPair + 2; i++) assert.equal(await login('bob@example.com', password, '192.0.2.44'), 200);
});

test('one place trying many accounts, and many places trying one, are both stopped', () => {
 let attempt = createAttemptLimiter();
 const tryLogin = (email, address, now = 0) => attempt({ loginPair: `${email} ${address}`, loginAddress: address, loginEmail: email }, now);
 for (let i = 0; i < LIMITS.loginAddress; i++) assert.ok(tryLogin(`u${i}`, 'a'));
 assert.equal(tryLogin('new', 'a'), null);
 assert.ok(tryLogin('new', 'b'));
 assert.ok(tryLogin('new', 'a', 15 * 60_000), 'the limit ends after 15 minutes');
 attempt = createAttemptLimiter();
 for (let i = 0; i < LIMITS.loginEmail; i++) assert.ok(tryLogin('amy', `p${i}`));
 assert.equal(tryLogin('amy', 'another'), null);
});

test('addresses come from the proxy and IPv6 networks count as one', () => {
 assert.equal(clientAddress({ headers: { 'x-forwarded-for': '1.1.1.1', 'cf-connecting-ip': '2.2.2.2' } }), '2.2.2.2');
 assert.equal(clientAddress({ headers: { 'x-forwarded-for': '1.1.1.1' }, socket: { remoteAddress: '::ffff:127.0.0.1' } }), '127.0.0.1');
 assert.equal(addressKey('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
 assert.equal(addressKey('2001:DB8:1:2::9'), addressKey('2001:db8:1:2:ffff::1'));
 assert.notEqual(addressKey('2001:db8:1:3::9'), addressKey('2001:db8:1:2::9'));
 assert.equal(addressKey('::1'), '0:0:0:0::/64');
 assert.equal(addressKey('garbage'), 'unknown');
});
