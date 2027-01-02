import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { PGlite } from '@electric-sql/pglite';

const pg = new PGlite();
const { runMigrations } = await import('../scripts/migrations.mjs');
await runMigrations({
  exec: sql => pg.exec(sql),
  query: (sql, params) => pg.query(sql, params),
  log: () => {},
});

process.env.DATABASE_URL ||= 'postgres://postgres@localhost:55432/pglite_placeholder';
process.env.DEMO_MODE = 'true';
process.env.APP_URL = 'http://localhost:3198';
const dbMod = await import('../db.mjs');
dbMod.db.query = (sql, params) => pg.query(sql, params);
dbMod.db.connect = async () => ({
  query: (sql, params) => pg.query(sql, params),
  release() {},
});

const { server } = await import('../server.mjs');
const origin = 'http://localhost:3198';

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

function waitForChunk(res, match, timeout = 3000) {
  return new Promise((resolve, reject) => {
    if (res.text.includes(match)) return resolve(res.text);
    const t = setTimeout(() => reject(new Error(`waitForChunk timeout (${match})`)), timeout);
    const onChunk = () => {
      if (res.text.includes(match)) {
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

test('event deletion covers regular, all-day, recurring (single/future), assignee, team editor/viewer, shared calendar, version conflict, and SSE', async () => {
  const owner = await login('DelOwner');
  const editor = await login('DelEditor');
  const viewer = await login('DelViewer');
  const editorMe = (await request('/api/me', { cookie: editor })).data;

  const personal = (await request('/api/calendars', { cookie: owner, method: 'POST', data: { name: 'Personal' } })).data;
  const ws = (await request('/api/workspaces', { cookie: owner, method: 'POST', data: { name: 'Team WS' } })).data;
  const team = (await request('/api/calendars', { cookie: owner, method: 'POST', data: { name: 'Team Cal', workspace_id: ws.id } })).data;

  const invPersonalEd = (await request(`/api/calendars/${personal.id}/invites`, { cookie: owner, method: 'POST', data: { role: 'editor' } })).data;
  assert.equal((await request(`/api/invite/${invPersonalEd.token}`, { cookie: editor, method: 'POST' })).status, 200);

  const invTeamEd = (await request(`/api/calendars/${team.id}/invites`, { cookie: owner, method: 'POST', data: { role: 'editor' } })).data;
  assert.equal((await request(`/api/invite/${invTeamEd.token}`, { cookie: editor, method: 'POST' })).status, 200);

  const invTeamVw = (await request(`/api/calendars/${team.id}/invites`, { cookie: owner, method: 'POST', data: { role: 'viewer' } })).data;
  assert.equal((await request(`/api/invite/${invTeamVw.token}`, { cookie: viewer, method: 'POST' })).status, 200);

  // Open SSE stream to verify delete triggers `event: change`
  const sse = invoke(`/api/calendars/${personal.id}/stream`, { cookie: editor });
  sse.start();
  await waitForChunk(sse.res, 'event: change');

  // 1. Regular timed event + SSE broadcast
  await request(`/api/calendars/${personal.id}/events`, {
    cookie: owner, method: 'POST',
    data: { title: 'Regular', start_at: '2026-12-10T01:00:00.000Z', end_at: '2026-12-10T02:00:00.000Z', color: 'sage', notes: '' },
  });
  let list = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data;
  const regular = list.find(e => e.title === 'Regular');
  sse.res.text = '';
  const changePromise = waitForChunk(sse.res, 'event: change');
  let del = await request(`/api/calendars/${personal.id}/events/${regular.id}`, {
    cookie: owner, method: 'DELETE', data: { version: regular.version },
  });
  assert.equal(del.status, 200);
  await changePromise;
  sse.req.emit('close');

  // 2. All-day event
  await request(`/api/calendars/${personal.id}/events`, {
    cookie: owner, method: 'POST',
    data: { title: 'AllDay', all_day: true, start_date: '2026-12-11', end_date: '2026-12-12', color: 'blue', notes: '' },
  });
  list = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data;
  const allDay = list.find(e => e.title === 'AllDay');
  del = await request(`/api/calendars/${personal.id}/events/${allDay.id}`, {
    cookie: owner, method: 'DELETE', data: { version: allDay.version },
  });
  assert.equal(del.status, 200);

  // 3. Recurring timed event: single vs future
  await request(`/api/calendars/${personal.id}/events`, {
    cookie: owner, method: 'POST',
    data: { title: 'RecurTimed', start_at: '2026-12-12T01:00:00.000Z', end_at: '2026-12-12T02:00:00.000Z', color: 'sage', notes: '', repeat_frequency: 'weekly', repeat_count: 4 },
  });
  let recur = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data.filter(e => e.title === 'RecurTimed');
  assert.equal(recur.length, 4);
  del = await request(`/api/calendars/${personal.id}/events/${recur[1].id}`, {
    cookie: owner, method: 'DELETE', data: { version: recur[1].version },
  });
  assert.equal(del.status, 200);
  recur = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data.filter(e => e.title === 'RecurTimed');
  assert.equal(recur.length, 3);
  del = await request(`/api/calendars/${personal.id}/events/${recur[1].id}`, {
    cookie: owner, method: 'DELETE', data: { version: recur[1].version, series_scope: 'future' },
  });
  assert.equal(del.status, 200);
  recur = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data.filter(e => e.title === 'RecurTimed');
  assert.equal(recur.length, 1);

  // 4. Recurring all-day event: future
  await request(`/api/calendars/${personal.id}/events`, {
    cookie: owner, method: 'POST',
    data: { title: 'RecurAllDay', all_day: true, start_date: '2026-12-15', end_date: '2026-12-16', color: 'sage', notes: '', repeat_frequency: 'weekly', repeat_count: 3 },
  });
  let recurAllDay = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data.filter(e => e.title === 'RecurAllDay');
  assert.equal(recurAllDay.length, 3);
  del = await request(`/api/calendars/${personal.id}/events/${recurAllDay[1].id}`, {
    cookie: owner, method: 'DELETE', data: { version: recurAllDay[1].version, series_scope: 'future' },
  });
  assert.equal(del.status, 200);
  recurAllDay = (await request(`/api/calendars/${personal.id}/events`, { cookie: owner })).data.filter(e => e.title === 'RecurAllDay');
  assert.equal(recurAllDay.length, 1);

  // 5. Event with assignee + 6. Team calendar editor + 7. Team calendar viewer
  await request(`/api/calendars/${team.id}/events`, {
    cookie: owner, method: 'POST',
    data: { title: 'Assigned', start_at: '2026-12-10T03:00:00.000Z', end_at: '2026-12-10T04:00:00.000Z', color: 'sage', notes: '', assignee_id: editorMe.user.id },
  });
  const teamEv = (await request(`/api/calendars/${team.id}/events`, { cookie: viewer })).data.find(e => e.title === 'Assigned');
  const viewerDel = await request(`/api/calendars/${team.id}/events/${teamEv.id}`, {
    cookie: viewer, method: 'DELETE', data: { version: teamEv.version },
  });
  assert.equal(viewerDel.status, 403);
  const staleDel = await request(`/api/calendars/${team.id}/events/${teamEv.id}`, {
    cookie: editor, method: 'DELETE', data: { version: teamEv.version + 99 },
  });
  assert.equal(staleDel.status, 409);
  const editorDel = await request(`/api/calendars/${team.id}/events/${teamEv.id}`, {
    cookie: editor, method: 'DELETE', data: { version: teamEv.version },
  });
  assert.equal(editorDel.status, 200);

  // 8. Shared personal calendar editor
  await request(`/api/calendars/${personal.id}/events`, {
    cookie: owner, method: 'POST',
    data: { title: 'SharedDel', start_at: '2026-12-10T09:00:00.000Z', end_at: '2026-12-10T10:00:00.000Z', color: 'sage', notes: '' },
  });
  const sharedEv = (await request(`/api/calendars/${personal.id}/events`, { cookie: editor })).data.find(e => e.title === 'SharedDel');
  assert.equal((await request(`/api/calendars/${personal.id}/events/${sharedEv.id}`, {
    cookie: editor, method: 'DELETE', data: { version: sharedEv.version },
  })).status, 200);
});

test('macOS WKUIDelegate implements JS confirm/alert/prompt, client surfaces delete errors, and modal action buttons are aligned', async () => {
  const swift = await readFile(new URL('../macos/Sources/MainWindowController.swift', import.meta.url), 'utf8');
  assert.match(swift, /runJavaScriptConfirmPanelWithMessage/);
  assert.match(swift, /runJavaScriptAlertPanelWithMessage/);
  assert.match(swift, /runJavaScriptTextInputPanelWithPrompt/);

  const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(appJs, /let deletingEvent=false;/);
  assert.match(appJs, /errEl\.scrollIntoView\(\{block:'nearest'\}\)/);

  const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /dialog#event-dialog \.dialog-actions\{[^}]*flex-wrap:nowrap/);
  assert.match(css, /dialog#event-dialog \.dialog-actions :is\(\.primary,\.secondary,\.danger\)\{[^}]*white-space:nowrap/);
  assert.match(css, /:root\[data-theme="dark"\] dialog#event-dialog \.dialog-actions \.danger/);

  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const localeJs = await readFile(new URL('../public/locale.js', import.meta.url), 'utf8');
  const swJs = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(html, /style\.css\?v=20\d{6}-/);
  assert.match(html, /locale\.js\?v=20\d{6}-/);
  assert.match(localeJs, /app\.js\?v=20\d{6}-/);
  assert.match(swJs, /moa-static-v2[3-9]/);
});

test('Delete and Backspace remove the selected or open event, and the series scope only counts while its dialog is open', async () => {
  const appJs = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const from = appJs.indexOf('let deletingEvent=false;');
  const keys = appJs.indexOf("window.addEventListener('keydown'", from);
  const source = appJs.slice(from, appJs.indexOf('\n});', keys) + 4);

  async function press({ key = 'Delete', tag = 'BODY', open = false, scope = 'single', readonly = false, answer = true, next = null, failure = null }) {
    const calls = [], asked = [];
    let onKey;
    const event = { id: 'e1', calendar_id: 'c1', series_id: 's1', version: 3, title: 'T' };
    const nodes = {
      '#event-dialog': { open, close() { this.open = false; } },
      '#event-series-scope': { value: scope },
      '#settings-page': { hidden: true },
    };
    const context = vm.createContext({
      $: selector => nodes[selector] || null,
      document: {
        addEventListener() {},
        querySelector: selector => (selector.includes('dialog[open]') || selector === '#event-dialog[open]') && open ? {} : null,
      },
      window: { addEventListener: (name, handler) => { onKey = handler; } },
      calendars: [{ id: 'c1' }], current: { id: 'c1' }, copiedEvent: null,
      selectedEvent: open ? null : event, editing: open ? event : null,
      calendarIsReadOnly: () => readonly,
      translateMessage: text => text, tr: text => text, undoLabel: () => 'undo', toast() {},
      confirm: message => { asked.push(message); return answer; },
      api: async (...args) => { calls.push(args); if (failure) throw new Error(failure); },
      loadAllSelectedEvents: () => (next ? new Promise(() => {}) : Promise.resolve()), renderCalendar() {},
    });
    vm.runInContext(source, context);
    onKey({ key, target: { tagName: tag }, preventDefault() {} });
    await new Promise(resolve => setImmediate(resolve));
    if (next) {
      context.selectedEvent = { ...event, id: next };
      onKey({ key, target: { tagName: tag }, preventDefault() {} });
      await new Promise(resolve => setImmediate(resolve));
    }
    return { asked: asked.length, sent: calls.map(([path, method, body]) => [path, method, { ...body }]) };
  }

  const one = [['/api/calendars/c1/events/e1', 'DELETE', { version: 3 }]];
  const future = [['/api/calendars/c1/events/e1', 'DELETE', { version: 3, series_scope: 'future' }]];
  for (const key of ['Delete', 'Backspace']) {
    assert.deepEqual(await press({ key }), { asked: 1, sent: one }, `${key} on a selected event`);
    assert.deepEqual(await press({ key, open: true }), { asked: 1, sent: one }, `${key} in the open event`);
  }
  assert.deepEqual((await press({ open: true, scope: 'future' })).sent, future, 'scope chosen in the open dialog');
  assert.deepEqual((await press({ scope: 'future' })).sent, one, 'scope left over from a closed dialog');
  assert.deepEqual((await press({ next: 'e2' })).sent.map(([path]) => path.slice(-2)), ['e1', 'e2'], 'next deletion while the list is still reloading');
  assert.equal((await press({ next: 'e2', failure: 'x' })).sent.length, 2, 'next deletion after a failed one');
  assert.deepEqual(await press({ answer: false }), { asked: 1, sent: [] }, 'cancelled');
  assert.deepEqual(await press({ readonly: true }), { asked: 0, sent: [] }, 'read-only calendar');
  assert.deepEqual(await press({ tag: 'INPUT' }), { asked: 0, sent: [] }, 'typing in a field');
});
