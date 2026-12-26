import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';

const origin = 'https://calendar.example';
process.env.APP_URL = origin;
// Never connected: db.query is replaced with an in-memory PGlite below.
process.env.DATABASE_URL = 'postgres://postgres@localhost:1/pglite_placeholder';
const { handleRequest, db } = await import('../server.mjs');
const { overLimit } = await import('../rate-limit.mjs');
const { MCP_TOKEN_LIMIT } = await import('../mcp-tokens.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
let pg;

async function http(path, { method = 'GET', data, raw, headers = {} } = {}) {
 const req = Readable.from(raw !== undefined ? [raw] : data ? [JSON.stringify(data)] : []);
 Object.assign(req, { method, url: path, headers });
 const res = { headers: {}, status: 200, text: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, write(c) { this.text += c; }, end(c) { this.text += c || ''; },
  writeHead(status, extra = {}) { this.status = status; this.headersSent = true; for (const [k, v] of Object.entries(extra)) this.setHeader(k, v); } };
 await handleRequest(req, res);
 return { status: res.status, headers: res.headers, data: res.text ? JSON.parse(res.text) : null };
}
const app = (user, path, method = 'GET', data) => http(path, { method, data, headers: { origin, cookie: `session=${user}` } });
const connect = async (user, can_write) => (await app(user, '/api/me/mcp-tokens', 'POST', { name: 'Test AI', can_write })).data;
const rpc = (token, method, params, headers = {}) => http('/mcp', { method: 'POST', data: { jsonrpc: '2.0', id: 1, method, params }, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } });
async function call(token, name, args = {}) {
 const { data } = await rpc(token, 'tools/call', { name, arguments: args });
 if (data.error) return { rpcError: data.error };
 const text = data.result.content[0].text;
 return data.result.isError ? { error: text } : JSON.parse(text);
}
const modern = (method, extra = {}) => [{ ...extra, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(extra.name ? { 'mcp-name': extra.name } : {}) }];

let mine, viewed, foreign, imported, write, read;
before(async () => {
 pg = new PGlite();
 const dir = new URL('../db/', import.meta.url);
 for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
 db.query = async (sql, values) => { const r = await pg.query(sql, values); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
 db.connect = async () => ({ query: db.query, release() {} });
 for (const id of ['amy', 'bob']) {
  await pg.query('INSERT INTO users(id,name) VALUES($1,$1)', [id]);
  await pg.query('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [hash(id), id, Date.now() + 390 * 86_400_000]);
 }
 const make = async (user, name) => (await app(user, '/api/calendars', 'POST', { name })).data.id;
 mine = await make('amy', 'Mine'); imported = await make('amy', 'Imported'); viewed = await make('bob', 'Bob shared'); foreign = await make('bob', 'Bob private');
 await pg.query("UPDATE calendars SET source_provider='google' WHERE id=$1", [imported]);
 await pg.query("INSERT INTO members(calendar_id,user_id,role) VALUES($1,'amy','viewer')", [viewed]);
 write = (await connect('amy', true)).token; read = (await connect('amy', false)).token;
});
after(async () => { await pg.close(); await db.end(); });

test('the endpoint accepts only valid tokens, own origin and POST', async () => {
 for (const token of [undefined, 'moa_mcp_' + 'a'.repeat(43), 'amy']) {
  const denied = await rpc(token, 'tools/list');
  assert.equal(denied.status, 401);
  assert.match(denied.headers['www-authenticate'], /^Bearer/);
 }
 // A login cookie alone must never work here.
 assert.equal((await http('/mcp', { method: 'POST', data: { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers: { origin, cookie: 'session=amy' } })).status, 401);
 assert.equal((await rpc(write, 'tools/list', {}, { origin: 'https://evil.example' })).status, 403);
 assert.equal((await http('/mcp')).status, 405);
 // And an MCP token does not open the ordinary API.
 assert.equal((await http('/api/calendars', { headers: { authorization: `Bearer ${write}` } })).status, 401);
});

test('older clients connect with an initialize handshake', async () => {
 const started = await rpc(read, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
 assert.equal(started.data.result.protocolVersion, '2025-06-18');
 assert.equal((await rpc(read, 'initialize', { protocolVersion: '1999-01-01' })).data.result.protocolVersion, '2025-11-25');
 const notified = await http('/mcp', { method: 'POST', data: { jsonrpc: '2.0', method: 'notifications/initialized' }, headers: { authorization: `Bearer ${read}` } });
 assert.deepEqual([notified.status, notified.data], [202, null]);
 assert.deepEqual((await rpc(read, 'ping')).data.result, {});
 assert.equal((await rpc(read, 'nope')).data.error.code, -32601);
});

test('current clients describe themselves in every request', async () => {
 const discovered = (await rpc(read, 'server/discover', ...modern('server/discover'))).data.result;
 assert.equal(discovered.resultType, 'complete');
 assert.ok(discovered.supportedVersions.includes('2026-07-28'));
 const listed = (await rpc(read, 'tools/list', ...modern('tools/list'))).data.result;
 assert.equal(listed.cacheScope, 'private');
 const [params, headers] = modern('tools/call', { name: 'list_calendars' });
 assert.equal((await rpc(read, 'tools/call', params, headers)).data.result.resultType, 'complete');
 const mismatch = await rpc(read, 'tools/call', params, { ...headers, 'mcp-name': 'delete_event' });
 assert.deepEqual([mismatch.status, mismatch.data.error.code], [400, -32020]);
 const future = await rpc(read, 'tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } }, { 'mcp-protocol-version': '2030-01-01', 'mcp-method': 'tools/list' });
 assert.deepEqual([future.status, future.data.error.code], [400, -32022]);
 assert.equal((await rpc(read, 'nope', ...modern('nope'))).status, 404);
});

test('malformed messages are rejected', async () => {
 const headers = { authorization: `Bearer ${read}` };
 assert.equal((await http('/mcp', { method: 'POST', raw: '{', headers })).data.error.code, -32700);
 for (const raw of ['null', '[]', '{"jsonrpc":"2.0","id":null,"method":"ping"}', '{"jsonrpc":"2.0","id":1,"method":"ping","params":[]}']) assert.equal((await http('/mcp', { method: 'POST', raw, headers })).status, 400, raw);
 assert.equal((await http('/mcp', { method: 'POST', raw: 'x'.repeat(40_000), headers })).status, 413);
});

test('calendars follow membership, and Google imports stay out', async () => {
 const { calendars } = await call(write, 'list_calendars');
 assert.deepEqual(new Set(calendars.map(c => c.id)), new Set([mine, viewed]));
 assert.equal(calendars.find(c => c.id === viewed).can_edit, false);
 for (const calendar_id of [foreign, imported, `${mine}/settings`]) {
  assert.match((await call(write, 'list_events', { calendar_id })).error, /No such calendar/);
  assert.match((await call(write, 'create_event', { calendar_id, title: 'x', start: '2027-01-01', end: '2027-01-01' })).error, /No such calendar/);
 }
 assert.ok((await call(write, 'create_event', { calendar_id: viewed, title: 'x', start: '2027-01-01', end: '2027-01-01' })).error);
 assert.equal((await pg.query('SELECT count(*)::int AS n FROM events WHERE calendar_id=$1', [viewed])).rows[0].n, 0);
});

test('a read-only connection cannot see or call tools that change events', async () => {
 const names = async token => (await rpc(token, 'tools/list')).data.result.tools.map(t => t.name);
 assert.deepEqual(await names(read), ['list_calendars', 'list_events']);
 assert.deepEqual(await names(write), ['list_calendars', 'list_events', 'create_event', 'update_event', 'delete_event']);
 assert.match((await call(read, 'create_event', { calendar_id: mine, title: 'x', start: '2027-01-01', end: '2027-01-01' })).rpcError.message, /read-only/);
});

test('events can be created, found, changed and deleted', async () => {
 const created = await call(write, 'create_event', { calendar_id: mine, title: 'Dentist', start: '2027-03-02T10:00', end: '2027-03-02T11:30', location: 'Seoul', notes: 'Bring card', category: 'Health', color: 'blue', reminder_minutes: 30 });
 assert.equal(created.created, 1);
 const find = async (query, from = '2027-03-01', to = '2027-03-31') => (await call(write, 'list_events', { from, to, query })).events;
 let [event] = await find('dentist');
 assert.deepEqual([event.start, event.end, event.location, event.reminder_minutes], ['2027-03-02T10:00', '2027-03-02T11:30', 'Seoul', 30]);
 assert.deepEqual(await find('dentist', '2027-03-03'), []);
 // Stored in UTC using the calendar's zone (Seoul).
 assert.equal(new Date((await pg.query('SELECT start_at FROM events WHERE id=$1', [event.id])).rows[0].start_at).toISOString(), '2027-03-02T01:00:00.000Z');

 const ids = { calendar_id: mine, event_id: event.id };
 const moved = (await call(write, 'update_event', { ...ids, start: '2027-03-05T14:00' })).event;
 assert.deepEqual([moved.start, moved.end, moved.title, moved.notes, moved.category, moved.reminder_minutes], ['2027-03-05T14:00', '2027-03-05T15:30', 'Dentist', 'Bring card', 'Health', 30]);
 const days = (await call(write, 'update_event', { ...ids, all_day: true, start: '2027-03-05', end: '2027-03-06' })).event;
 assert.deepEqual([days.all_day, days.start, days.end], [true, '2027-03-05', '2027-03-06']);
 const shifted = (await call(write, 'update_event', { ...ids, start: '2027-03-10' })).event;
 assert.deepEqual([shifted.start, shifted.end], ['2027-03-10', '2027-03-11']);
 assert.equal((await find('dentist', '2027-03-11', '2027-03-11')).length, 1);
 assert.equal((await find('dentist', '2027-03-12', '2027-03-12')).length, 0);
 const deleted = await call(write, 'delete_event', ids);
 assert.equal(deleted.event.title, 'Dentist');
 assert.match((await call(write, 'delete_event', ids)).error, /No such event/);
});

test('repeating events can be deleted from one date onward', async () => {
 assert.equal((await call(write, 'create_event', { calendar_id: mine, title: 'Class', start: '2027-05-03', end: '2027-05-03', repeat: { frequency: 'weekly', count: 4 } })).created, 4);
 const list = async () => (await call(write, 'list_events', { calendar_id: mine, from: '2027-05-01', to: '2027-06-30' })).events;
 const all = await list();
 assert.equal(all[0].repeats, true);
 await call(write, 'delete_event', { calendar_id: mine, event_id: all[2].id, apply_to: 'this_and_future' });
 assert.deepEqual((await list()).map(e => e.start), ['2027-05-03', '2027-05-10']);
});

test('events copied from Google are hidden and cannot be changed', async () => {
 await call(write, 'create_event', { calendar_id: mine, title: 'From Google', start: '2027-07-01', end: '2027-07-01' });
 const range = { calendar_id: mine, from: '2027-07-01', to: '2027-07-01' };
 const { events: [event] } = await call(write, 'list_events', range);
 await pg.query("INSERT INTO calendar_migration_copies(target_calendar_id,source_key,local_event_id) VALUES($1,'k',$2)", [mine, event.id]);
 assert.deepEqual(await call(write, 'list_events', range), { from: '2027-07-01', to: '2027-07-01', events: [], google_events_hidden: 1 });
 assert.match((await call(write, 'update_event', { calendar_id: mine, event_id: event.id, title: 'x' })).error, /Google/);
});

test('bad arguments explain themselves and long lists are cut', async () => {
 const base = { calendar_id: mine, title: 'x', start: '2027-01-01T09:00', end: '2027-01-01T10:00' };
 for (const [args, message] of [
  [{ ...base, title: undefined }, /Missing argument: title/], [{ ...base, owner: 'bob' }, /Unknown argument: owner/], [{ ...base, constructor: 'x' }, /Unknown argument/],
  [{ ...base, title: 3 }, /title must be a string/], [{ ...base, color: 'red' }, /color must be one of/], [{ ...base, start: 'tomorrow' }, /start must look like/],
  [{ ...base, start: '2027-02-30T09:00' }, /not a valid time/], [{ ...base, repeat: { frequency: 'hourly', count: 2 } }, /repeat.frequency/],
 ]) assert.match((await call(write, 'create_event', args)).error, message);
 assert.ok((await call(write, 'create_event', { ...base, end: '2027-01-01T08:00' })).error);
 await call(write, 'create_event', { calendar_id: mine, title: 'Many', start: '2027-09-01', end: '2027-09-01', repeat: { frequency: 'weekly', count: 3 } });
 const cut = await call(write, 'list_events', { from: '2027-09-01', to: '2027-09-30', limit: 2 });
 assert.deepEqual([cut.events.length, cut.total, cut.truncated], [2, 3, true]);
});

test('tokens are private, limited, expiring and revocable', async () => {
 const stored = (await pg.query('SELECT * FROM mcp_tokens')).rows;
 assert.ok(!JSON.stringify(stored).includes(write));
 const listed = (await app('amy', '/api/me/mcp-tokens')).data;
 assert.equal(listed.url, `${origin}/mcp`);
 assert.ok(!JSON.stringify(listed).includes(hash(write)) && listed.tokens.some(t => t.last_used_at));
 assert.equal((await http('/api/me/mcp-tokens')).status, 401);
 for (const data of [{ name: ' ', can_write: true }, { name: 'x'.repeat(51), can_write: true }, { name: 'x' }]) assert.equal((await app('bob', '/api/me/mcp-tokens', 'POST', data)).status, 400);

 const extra = await connect('bob', false);
 assert.equal((await app('amy', `/api/me/mcp-tokens/${extra.id}`, 'DELETE', {})).status, 404);
 assert.equal((await rpc(extra.token, 'ping')).status, 200);
 await pg.query("UPDATE users SET status='SUSPENDED' WHERE id='bob'");
 assert.equal((await rpc(extra.token, 'ping')).status, 401);
 await pg.query("UPDATE users SET status='ACTIVE' WHERE id='bob'");
 await pg.query("UPDATE mcp_tokens SET expires_at=now()-interval '1 second' WHERE id=$1", [extra.id]);
 assert.equal((await rpc(extra.token, 'ping')).status, 401);
 const second = await connect('bob', false);
 assert.equal((await app('bob', `/api/me/mcp-tokens/${second.id}`, 'DELETE', {})).status, 200);
 assert.equal((await rpc(second.token, 'ping')).status, 401);
 for (let i = 0; i < MCP_TOKEN_LIMIT; i++) assert.ok((await connect('bob', false)).token);
 assert.equal((await app('bob', '/api/me/mcp-tokens', 'POST', { name: 'over', can_write: false })).status, 400);
});

test('each connection is rate limited on its own', () => {
 for (let i = 0; i < 120; i++) assert.equal(overLimit('a', { now: 1000 }), false);
 assert.equal(overLimit('a', { now: 1000 }), true);
 assert.equal(overLimit('b', { now: 1000 }), false);
 assert.equal(overLimit('a', { now: 61_000 }), false);
});

test('AI connections have their own place in the settings menu', () => {
 const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
 const html = read('../public/index.html');
 assert.match(html, /<a href="\/settings\/ai" data-settings-section="ai">/);
 assert.match(html, /<option value="ai">/);
 assert.match(html, /data-settings-panel="ai" hidden><div [^>]*id="ai-connections-section"/);
 assert.match(read('../public/app.js'), /if\(section==='ai'\)aiConnections\?\.load\(\)/);
});

test('the settings section escapes names and offers a ready command', async () => {
 const { aiConnectionCopy, renderConnections, renderNewConnection } = await import('../public/ai-connections.js');
 assert.deepEqual(Object.keys(aiConnectionCopy.en), Object.keys(aiConnectionCopy.ko));
 assert.deepEqual(Object.keys(aiConnectionCopy.ja), Object.keys(aiConnectionCopy.ko));
 const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
 const html = renderConnections([{ id: '1', name: '<img src=x>', can_write: true, last_used_at: null, expires_at: 0 }], { locale: 'ko', esc, formatDate: String });
 assert.ok(!html.includes('<img'));
 assert.match(renderNewConnection({ url: `${origin}/mcp`, token: 'T' }, { locale: 'en', esc }), /claude mcp add --transport http moa-calendar https:\/\/calendar\.example\/mcp --header &quot;Authorization: Bearer T&quot;/);
});
