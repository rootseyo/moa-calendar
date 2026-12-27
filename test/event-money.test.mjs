import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';
import { formatWon, moneyCopy, monthlyMoney, parseAmount, renderMonthlyMoney, signedWon } from '../public/event-money.js';

const origin = 'https://calendar.example';
process.env.APP_URL = origin;
// Never connected: db.query is replaced with an in-memory PGlite below.
process.env.DATABASE_URL = 'postgres://postgres@localhost:1/pglite_placeholder';
const { handleRequest, db } = await import('../server.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
let pg, calendar, other;

async function http(path, { method = 'GET', data, headers = {} } = {}) {
 const req = Readable.from(data ? [JSON.stringify(data)] : []);
 Object.assign(req, { method, url: path, headers });
 const res = { headers: {}, status: 200, text: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, write(c) { this.text += c; }, end(c) { this.text += c || ''; },
  writeHead(status, extra = {}) { this.status = status; this.headersSent = true; for (const [k, v] of Object.entries(extra)) this.setHeader(k, v); } };
 await handleRequest(req, res);
 return res;
}
const app = async (user, path, method = 'GET', data) => {
 const res = await http(path, { method, data, headers: { origin, cookie: `session=${user}` } });
 return { status: res.status, data: JSON.parse(res.text) };
};
const event = (title, extra = {}) => ({ title, start: '2027-03-02T10:00', end: '2027-03-02T11:00', color: 'sage', notes: '', ...extra });
const events = async (user = 'amy', id = calendar) => (await app(user, `/api/calendars/${id}/events`)).data;
const find = async title => (await events()).filter(item => item.title === title);
const path = (item, id = calendar) => `/api/calendars/${id}/events/${item.id}`;

before(async () => {
 pg = new PGlite();
 const dir = new URL('../db/', import.meta.url);
 for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
 db.query = async (sql, values) => { const r = await pg.query(sql, values); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
 db.connect = async () => ({ query: db.query, release() {} });
 for (const id of ['amy', 'ed', 'vic']) {
  await pg.query('INSERT INTO users(id,name) VALUES($1,$1)', [id]);
  await pg.query('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [hash(id), id, Date.now() + 390 * 86_400_000]);
 }
 calendar = (await app('amy', '/api/calendars', 'POST', { name: 'Work' })).data.id;
 other = (await app('amy', '/api/calendars', 'POST', { name: 'Other' })).data.id;
 await pg.query("INSERT INTO members(calendar_id,user_id,role) VALUES($1,'ed','editor'),($1,'vic','viewer')", [calendar]);
});
after(async () => { await pg.close(); await db.end(); });

test('an amount is saved, kept by edits that do not mention it, changed and removed', async () => {
 const money = { kind: 'income', amount: 1_500_000, settled: false };
 assert.equal((await app('amy', `/api/calendars/${calendar}/events`, 'POST', event('Shoot', { money }))).status, 200);
 let [saved] = await find('Shoot');
 assert.deepEqual(saved.money, money);
 // Dragging an event sends no money field.
 await app('amy', path(saved), 'PUT', event('Shoot', { start: '2027-03-03T10:00', end: '2027-03-03T11:00', version: saved.version }));
 [saved] = await find('Shoot');
 assert.deepEqual(saved.money, money);
 await app('ed', path(saved), 'PUT', event('Shoot', { version: saved.version, money: { ...money, settled: true } }));
 [saved] = await find('Shoot');
 assert.equal(saved.money.settled, true);
 await app('amy', path(saved), 'PUT', event('Shoot', { version: saved.version, money: null }));
 assert.equal('money' in (await find('Shoot'))[0], false);
});

test('unreadable amounts are refused and nothing is saved', async () => {
 for (const money of [{}, [], 'x', 5, { kind: 'gift', amount: 5 }, { kind: 'income', amount: 0 }, { kind: 'income', amount: -5 }, { kind: 'income', amount: 1.5 }, { kind: 'income', amount: '5' }, { kind: 'income', amount: 1e12 }, { kind: 'income', amount: 5, settled: 'yes' }]) {
  assert.equal((await app('amy', `/api/calendars/${calendar}/events`, 'POST', event('Bad', { money }))).status, 400, JSON.stringify(money));
 }
 assert.equal((await find('Bad')).length, 0);
});

test('a stale edit does not change the amount', async () => {
 await app('amy', `/api/calendars/${calendar}/events`, 'POST', event('Stale', { money: { kind: 'expense', amount: 10 } }));
 const [saved] = await find('Stale');
 assert.equal((await app('amy', path(saved), 'PUT', event('Stale', { version: saved.version + 1, money: null }))).status, 409);
 assert.equal((await find('Stale'))[0].money.amount, 10);
});

test('repeating events each get the amount, and later ones keep their own paid state', async () => {
 await app('amy', `/api/calendars/${calendar}/events`, 'POST', event('Lesson', { repeat_frequency: 'weekly', repeat_count: 4, money: { kind: 'income', amount: 50_000, settled: true } }));
 let lessons = await find('Lesson');
 assert.deepEqual(lessons.map(e => e.money.settled), [true, false, false, false]);
 const edit = (item, extra) => app('amy', path(item), 'PUT', event('Lesson', { start: item.start_at, end: item.end_at, version: item.version, ...extra }));
 await edit(lessons[3], { money: { ...lessons[3].money, settled: true } });
 lessons = await find('Lesson');
 await edit(lessons[1], { series_scope: 'future', money: { kind: 'income', amount: 60_000, settled: false } });
 lessons = await find('Lesson');
 assert.deepEqual(lessons.map(e => [e.money.amount, e.money.settled]), [[50_000, true], [60_000, false], [60_000, false], [60_000, true]]);
 // Changing only something else leaves individually set amounts alone.
 await edit(lessons[2], { money: { ...lessons[2].money, amount: 70_000 } });
 lessons = await find('Lesson');
 await edit(lessons[1], { series_scope: 'future', notes: 'Room 2', money: lessons[1].money });
 lessons = await find('Lesson');
 assert.deepEqual(lessons.map(e => e.money.amount), [50_000, 60_000, 70_000, 60_000]);
 await edit(lessons[2], { series_scope: 'future', money: null });
 assert.deepEqual((await find('Lesson')).map(e => e.money?.amount ?? null), [50_000, 60_000, null, null]);
});

test('an amount follows its event to another calendar and is deleted with it', async () => {
 await app('amy', `/api/calendars/${calendar}/events`, 'POST', event('Move', { money: { kind: 'expense', amount: 7 } }));
 const [saved] = await find('Move');
 const moved = await app('amy', path(saved), 'PUT', event('Move', { version: saved.version, calendar_id: other, money: { kind: 'expense', amount: 8, settled: true } }));
 assert.equal(moved.data.moved, true);
 const [there] = (await events('amy', other)).filter(e => e.title === 'Move');
 assert.deepEqual(there.money, { kind: 'expense', amount: 8, settled: true });
 await app('amy', path(there, other), 'DELETE', { version: there.version });
 assert.equal((await pg.query('SELECT 1 FROM event_amounts WHERE event_id=$1', [there.id])).rows.length, 0);
});

test('amounts reach only people who can edit: not viewers, share pages, feeds or AI', async () => {
 const secret = 987_654_321;
 await app('amy', `/api/calendars/${calendar}/events`, 'POST', event('Secret deal', { money: { kind: 'income', amount: secret } }));
 const [saved] = await find('Secret deal');
 assert.equal((await events('ed')).find(e => e.id === saved.id).money.amount, secret);
 const leaked = text => /987,?654,?321/.test(text) || /"money"/.test(text);

 const viewer = await events('vic');
 assert.ok(viewer.some(e => e.id === saved.id));
 assert.equal(leaked(JSON.stringify(viewer)), false);
 assert.equal((await app('vic', path(saved), 'PUT', event('Secret deal', { version: saved.version, money: null }))).status, 403);

 const token = (await app('amy', '/api/me/mcp-tokens', 'POST', { name: 'AI', can_write: true })).data.token;
 const mcp = async (name, args) => (await http('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).text;
 const listed = await mcp('list_events', { from: '2027-03-01', to: '2027-03-31' });
 assert.match(listed, /Secret deal/);
 assert.equal(leaked(listed), false);
 // An AI edit must not wipe what it cannot see.
 await mcp('update_event', { calendar_id: calendar, event_id: saved.id, notes: 'From AI' });
 const [edited] = await find('Secret deal');
 assert.deepEqual([edited.notes, edited.money.amount], ['From AI', secret]);

 const feed = (await app('amy', `/api/calendars/${calendar}/ical-feed`, 'POST', {})).data;
 const feedUrl = Object.values(feed).find(value => typeof value === 'string' && /^https?:/.test(value));
 const link = await app('amy', `/api/calendars/${calendar}/share-links`, 'POST', { label: 'Client', filter: 'all', show_details: true });
 const share = await app('amy', '/api/schedule-shares', 'POST', { title: 'Mine', period: 'month', calendar_id: calendar, target_date: '2027-03-02' });
 const pages = [feedUrl, link.data.url, share.data.url];
 for (const url of pages) {
  assert.ok(url, JSON.stringify([feed, link, share]));
  const page = (await http(`${new URL(url).pathname}${url === link.data.url ? '?m=2027-03' : ''}`)).text;
  assert.match(page, /Secret deal/, url);
  assert.equal(leaked(page), false, url);
 }
 const activity = JSON.stringify((await app('amy', `/api/calendars/${calendar}/activities`)).data);
 assert.equal(leaked(activity), false);
});

test('typed amounts are read strictly', () => {
 for (const [text, amount] of [['', null], ['  ', null], ['150000', 150000], ['1,500,000원', 1500000], ['₩ 3,000', 3000], ['１２３', 123]]) assert.equal(parseAmount(text), amount, text);
 for (const text of ['0', '-5', '1.5', '10만', 'abc', '1000000000000']) assert.ok(Number.isNaN(parseAmount(text)), text);
});

test('monthly totals count an event once, in the month it starts', () => {
 const item = (id, start, kind, amount, settled = false, extra = {}) => ({ id, title: id, start, money: { kind, amount, settled }, ...extra });
 const list = [
  item('a', '2027-03-31T00:00', 'income', 100, false, { end: '2027-04-03T00:00' }), item('b', '2027-03-01T09:00', 'income', 50, true), item('c', '2027-03-05T09:00', 'expense', 200),
  item('x', '2027-03-06T09:00', 'income', 999, false, { is_cancelled: true }), item('d', '2027-04-01T09:00', 'income', 7), { id: 'n', title: 'n', start: '2027-03-02T09:00' },
 ];
 const march = monthlyMoney(list, '2027-03');
 assert.deepEqual(Object.fromEntries(Object.entries(march.groups).map(([k, g]) => [k, g.total])), { income: 150, expense: -200, net: -50, unpaid: 100 });
 assert.deepEqual([march.count, march.groups.net.items.map(e => e.id)], [3, ['b', 'c', 'a']]);
 assert.equal(monthlyMoney(list, '2027-04').groups.income.total, 7);
 const html = renderMonthlyMoney({ summary: monthlyMoney([item('<b>', '2027-03-01T09:00', 'income', 5)], '2027-03'), filter: 'income', locale: 'ko', esc: s => s.replace(/</g, '&lt;'), dayLabel: () => '3월 1일' });
 assert.ok(!html.includes('<b>'));
 assert.deepEqual([signedWon(-1500, 'ko'), signedWon(0, 'ko'), formatWon(1500, 'en')], ['−1,500원', '0원', '₩1,500']);
 for (const lang of ['en', 'ja']) assert.deepEqual(Object.keys(moneyCopy[lang]), Object.keys(moneyCopy.ko));
});
