import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { PGlite } from '@electric-sql/pglite';
import {
  compareEventsBySortOrder,
  reorderEventIds,
  moveEventIdByStep,
} from '../public/event-utils.js';

const pg = new PGlite();
const { runMigrations } = await import('../scripts/migrations.mjs');
await runMigrations({
  exec: sql => pg.exec(sql),
  query: (sql, params) => pg.query(sql, params),
  log: () => {},
});

process.env.DATABASE_URL ||= 'postgres://postgres@localhost:55432/pglite_placeholder';
process.env.DEMO_MODE = 'true';
process.env.APP_URL = 'http://localhost:3197';
const dbMod = await import('../db.mjs');
dbMod.db.query = (sql, params) => pg.query(sql, params);
dbMod.db.connect = async () => ({
  query: (sql, params) => pg.query(sql, params),
  release() {},
});

const { server } = await import('../server.mjs');
const origin = 'http://localhost:3197';

function invoke(path, { cookie, method = 'GET', data } = {}) {
  const req = new Readable({
    read() {
      this.push(data !== undefined ? JSON.stringify(data) : null);
      if (data !== undefined) this.push(null);
    },
  });
  req.method = method;
  req.url = path;
  req.headers = {
    origin,
    ...(cookie ? { cookie } : {}),
    ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
  };
  const res = new EventEmitter();
  res.headers = {};
  res.status = 200;
  res.text = '';
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (status, headers = {}) => {
    res.status = status;
    res.headersSent = true;
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  };
  res.write = chunk => {
    res.text += chunk;
    res.emit('chunk', chunk);
    return true;
  };
  res.end = chunk => {
    if (chunk) res.write(chunk);
    res.emit('finish');
  };
  return { req, res, start: () => server.emit('request', req, res) };
}

async function request(path, opts = {}) {
  const { res, start } = invoke(path, opts);
  await new Promise(resolve => {
    res.once('finish', resolve);
    start();
  });
  let data = null;
  try { data = JSON.parse(res.text); } catch {}
  return {
    status: res.status,
    data,
    cookie: res.headers['set-cookie']?.split(';')[0] || '',
  };
}

async function login(name) {
  const r = await request('/auth/demo', { method: 'POST', data: { name } });
  assert.equal(r.status, 200);
  return r.cookie;
}

function waitForCount(res, match, targetCount, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const countOf = () => res.text.split(match).length - 1;
    if (countOf() >= targetCount) return resolve(res.text);
    const t = setTimeout(() => reject(new Error(`waitForCount timeout (${match} x${targetCount}, got ${countOf()})`)), timeout);
    const onChunk = () => {
      if (countOf() >= targetCount) {
        clearTimeout(t);
        res.off('chunk', onChunk);
        resolve(res.text);
      }
    };
    res.on('chunk', onChunk);
  });
}

after(async () => {
  await pg.close();
});

test('migration 046 adds events.sort_order and is idempotent', async () => {
  const sql046 = await readFile(new URL('../db/046_event_sort_order.sql', import.meta.url), 'utf8');
  // Re-running migration 046 directly must succeed without error
  await pg.exec(sql046);
  await pg.exec(sql046);

  const col = await pg.query(
    `SELECT data_type FROM information_schema.columns WHERE table_name = 'events' AND column_name = 'sort_order'`
  );
  assert.equal(col.rows.length, 1);
  assert.equal(col.rows[0].data_type, 'integer');

  const mig = await pg.query('SELECT version FROM schema_migrations WHERE version = 46');
  assert.equal(mig.rows.length, 1);
});

test('event reorder API persists order, enforces permissions/calendar ownership, and broadcasts SSE change', async () => {
  const owner = await login('ReorderOwner');
  const editor = await login('ReorderEditor');
  const viewer = await login('ReorderViewer');
  const outsider = await login('ReorderOutsider');

  const cal1 = (await request('/api/calendars', { cookie: owner, method: 'POST', data: { name: 'Main Cal' } })).data;
  const cal2 = (await request('/api/calendars', { cookie: owner, method: 'POST', data: { name: 'Other Cal' } })).data;

  const invEd = (await request(`/api/calendars/${cal1.id}/invites`, { cookie: owner, method: 'POST', data: { role: 'editor' } })).data;
  assert.equal((await request(`/api/invite/${invEd.token}`, { cookie: editor, method: 'POST' })).status, 200);
  const invVw = (await request(`/api/calendars/${cal1.id}/invites`, { cookie: owner, method: 'POST', data: { role: 'viewer' } })).data;
  assert.equal((await request(`/api/invite/${invVw.token}`, { cookie: viewer, method: 'POST' })).status, 200);

  const createEv = async (calId, title, start, end) => {
    const r = await request(`/api/calendars/${calId}/events`, {
      cookie: owner,
      method: 'POST',
      data: { title, start, end, color: 'sage', all_day: false, notes: '' },
    });
    assert.equal(r.status, 200);
    const list = (await request(`/api/calendars/${calId}/events`, { cookie: owner })).data;
    return list.find(e => e.title === title);
  };

  const evA = await createEv(cal1.id, 'Event A', '2026-12-15T09:00', '2026-12-15T10:00');
  const evB = await createEv(cal1.id, 'Event B', '2026-12-15T10:00', '2026-12-15T11:00');
  const evC = await createEv(cal1.id, 'Event C', '2026-12-15T11:00', '2026-12-15T12:00');
  const evNext = await createEv(cal1.id, 'Event Next Day', '2026-12-16T09:00', '2026-12-16T10:00');
  const evOtherCal = await createEv(cal2.id, 'Other Cal Event', '2026-12-15T09:30', '2026-12-15T10:30');

  // Initial order is chronological with null sort_order
  const initial = (await request(`/api/calendars/${cal1.id}/events`, { cookie: owner })).data;
  assert.deepEqual(initial.map(e => e.id), [evA.id, evB.id, evC.id, evNext.id]);
  assert.equal(initial[0].sort_order, null);

  // Open SSE stream for editor to verify real-time change broadcast
  const sse = invoke(`/api/calendars/${cal1.id}/stream`, { cookie: editor });
  sse.start();
  await waitForCount(sse.res, 'event: change', 1);

  // Owner reorders via eventIds
  const reorder1 = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: owner,
    method: 'PUT',
    data: { eventIds: [evC.id, evA.id, evB.id] },
  });
  assert.equal(reorder1.status, 200);
  assert.equal(reorder1.data.ok, true);
  assert.equal(reorder1.data.updated, 3);

  // SSE stream must receive a second 'event: change'
  await waitForCount(sse.res, 'event: change', 2);

  // Re-fetching events returns the persisted sort_order
  const afterReorder1 = (await request(`/api/calendars/${cal1.id}/events`, { cookie: owner })).data;
  assert.deepEqual(afterReorder1.map(e => e.id), [evC.id, evA.id, evB.id, evNext.id]);
  assert.deepEqual(afterReorder1.map(e => e.sort_order), [0, 1, 2, null]);

  // Editor can also reorder via items payload
  const reorder2 = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: editor,
    method: 'PUT',
    data: {
      items: [
        { id: evB.id, sort_order: 0 },
        { id: evC.id, sort_order: 1 },
        { id: evA.id, sort_order: 2 },
      ],
    },
  });
  assert.equal(reorder2.status, 200);
  await waitForCount(sse.res, 'event: change', 3);

  const afterReorder2 = (await request(`/api/calendars/${cal1.id}/events`, { cookie: viewer })).data;
  assert.deepEqual(afterReorder2.map(e => e.id), [evB.id, evC.id, evA.id, evNext.id]);

  // Viewer is blocked with 403
  const viewerRes = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: viewer,
    method: 'PUT',
    data: { eventIds: [evA.id, evB.id, evC.id] },
  });
  assert.equal(viewerRes.status, 403);

  // Outsider is blocked with 403
  const outsiderRes = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: outsider,
    method: 'PUT',
    data: { eventIds: [evA.id, evB.id, evC.id] },
  });
  assert.equal(outsiderRes.status, 403);

  // Cross-calendar event ID manipulation is blocked with 403
  const crossCalRes = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: owner,
    method: 'PUT',
    data: { eventIds: [evA.id, evOtherCal.id] },
  });
  assert.equal(crossCalRes.status, 403);

  // Read-only Google calendar is blocked with 403
  await pg.query("UPDATE calendars SET source_provider = 'google' WHERE id = $1", [cal2.id]);
  const roRes = await request(`/api/calendars/${cal2.id}/events/reorder`, {
    cookie: owner,
    method: 'PUT',
    data: { eventIds: [evOtherCal.id] },
  });
  assert.equal(roRes.status, 403);

  // Invalid payloads are rejected with 400
  const dupRes = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: owner,
    method: 'PUT',
    data: { eventIds: [evA.id, evA.id] },
  });
  assert.equal(dupRes.status, 400);

  const emptyRes = await request(`/api/calendars/${cal1.id}/events/reorder`, {
    cookie: owner,
    method: 'PUT',
    data: { eventIds: [] },
  });
  assert.equal(emptyRes.status, 400);

  // Order remains intact after all rejected attempts
  const finalEvents = (await request(`/api/calendars/${cal1.id}/events`, { cookie: owner })).data;
  assert.deepEqual(finalEvents.map(e => e.id), [evB.id, evC.id, evA.id, evNext.id]);

  // Close SSE stream cleanly
  sse.req.emit('close');
});

test('event-utils sorting and reordering helpers behave consistently', () => {
  const evs = [
    { id: 'e1', start: '2026-12-15T09:00', all_day: false, sort_order: null },
    { id: 'e2', start: '2026-12-15T11:00', all_day: false, sort_order: 0 },
    { id: 'e3', start: '2026-12-15T00:00', all_day: true, sort_order: null },
    { id: 'e4', start: '2026-12-15T10:00', all_day: false, sort_order: 1 },
  ];
  const sorted = [...evs].sort(compareEventsBySortOrder);
  assert.deepEqual(sorted.map(e => e.id), ['e2', 'e4', 'e3', 'e1']);

  assert.deepEqual(reorderEventIds(['a', 'b', 'c'], 'c', 'a', 'before'), ['c', 'a', 'b']);
  assert.deepEqual(reorderEventIds(['a', 'b', 'c'], 'a', 'b', 'after'), ['b', 'a', 'c']);
  assert.equal(reorderEventIds(['a', 'b', 'c'], 'a', 'b', 'before'), null); // no-op

  assert.deepEqual(moveEventIdByStep(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(moveEventIdByStep(['a', 'b', 'c'], 'b', 1), ['a', 'c', 'b']);
  assert.equal(moveEventIdByStep(['a', 'b', 'c'], 'a', -1), null);
  assert.equal(moveEventIdByStep(['a', 'b', 'c'], 'c', 1), null);
});

test('client 1-click select, 2nd-click openEvent, Esc/empty-space deselect, and todo checkbox isolation', async () => {
  const appSource = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

  // Verify the click handler implements 1-click select -> 2nd-click openEvent
  assert.match(appSource, /if\(e\.target\.closest\('\[data-todo-check\],\[data-reorder-move\]'\)\)return;/);
  assert.match(appSource, /const alreadySelected=selectedEvent\?\.id===evObj\.id;\s*setSelectedEvent\(evObj\);\s*if\(alreadySelected\)\{\s*openEvent\(evObj\);\s*\}/);

  // Verify empty space click and Escape key deselect
  assert.match(appSource, /if\(key==='escape'&&!document\.querySelector\('dialog\[open\]'\)&&selectedEvent\)\{\s*e\.preventDefault\(\);\s*setSelectedEvent\(null\);\s*return;\s*\}/);
  assert.match(appSource, /if\(key==='enter'&&!isMetaOrCtrl&&!e\.altKey&&!document\.querySelector\('dialog\[open\]'\)&&selectedEvent\)\{\s*e\.preventDefault\(\);\s*openEvent\(selectedEvent\);\s*return;\s*\}/);
  assert.match(appSource, /if\(e\.altKey&&\(key==='arrowup'\|\|key==='arrowdown'\)&&!document\.querySelector\('dialog\[open\]'\)&&selectedEvent\)/);
  assert.match(appSource, /document\.addEventListener\('click',e=>\{\s*if\(!selectedEvent\)return;\s*if\(document\.querySelector\('dialog\[open\]'\)\)return;\s*if\(e\.target\?\.closest\?\.\('\[data-event\],\[data-reorder-move\],dialog'\)\)return;\s*setSelectedEvent\(null\);\s*\}\);/);

  // Verify aria-selected is rendered and toggled
  assert.match(appSource, /aria-selected="\$\{isSelected\?'true':'false'\}"/);
  assert.match(appSource, /n\.setAttribute\('aria-selected',match\?'true':'false'\)/);

  // Simulate the exact 1-click -> 2-click -> switch -> checkbox -> deselect state machine
  let selectedEvent = null;
  const opened = [];
  const toggledTodos = [];
  const openEvent = ev => opened.push(ev.id);
  const setSelectedEvent = ev => { selectedEvent = ev || null; };
  const handleEventClick = (evObj, { isTodoCheck = false, isReorderMove = false } = {}) => {
    if (isTodoCheck) {
      toggledTodos.push(evObj.id);
      return;
    }
    if (isReorderMove) return;
    const alreadySelected = selectedEvent?.id === evObj.id;
    setSelectedEvent(evObj);
    if (alreadySelected) openEvent(evObj);
  };

  const ev1 = { id: 'ev-1' };
  const ev2 = { id: 'ev-2' };

  // 1st click selects ev1 without opening
  handleEventClick(ev1);
  assert.equal(selectedEvent?.id, 'ev-1');
  assert.deepEqual(opened, []);

  // Clicking todo checkbox on ev1 does not open or alter selection
  handleEventClick(ev1, { isTodoCheck: true });
  assert.deepEqual(toggledTodos, ['ev-1']);
  assert.deepEqual(opened, []);

  // 2nd click on already-selected ev1 opens it
  handleEventClick(ev1);
  assert.equal(selectedEvent?.id, 'ev-1');
  assert.deepEqual(opened, ['ev-1']);

  // Clicking a different event switches selection without opening
  handleEventClick(ev2);
  assert.equal(selectedEvent?.id, 'ev-2');
  assert.deepEqual(opened, ['ev-1']);

  // Empty space / Esc clears selection
  setSelectedEvent(null);
  assert.equal(selectedEvent, null);
});
