import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import {
  DEFAULT_TIMEZONE,
  getSupportedTimeZones,
  isValidTimeZone,
  resolveTimeZone,
  todayInTimeZone,
  zonedLocalToUtc,
  utcToZonedLocal,
  projectEventToTimeZone,
} from '../public/timezone.js';
import { repeatUtcEventRanges } from '../public/event-utils.js';
import { createWorkspace, getWorkspace, updateWorkspace } from '../workspaces.mjs';
import {
  todayIn,
  createShareLink,
  loadCustomerLink,
  loadLinkEvents,
  monthWindow,
  renderCustomerSharePage,
} from '../customer-shares.mjs';
import { formatIcsCalendar, formatIcsEvent, parseIcs } from '../ical.mjs';
import { checkAndDispatchDailyBriefings, checkAndDispatchReminders, getDateAndTimeInTimeZone } from '../push-notifications.mjs';
import { loadCalendarEventsByFeedToken, rotateCalendarIcalFeed } from '../account-and-feeds.mjs';
import { english, translateSource } from '../public/translations.js';
import { japanese } from '../public/japanese.js';

const dbDir = new URL('../db/', import.meta.url);
const migrationFiles = readdirSync(dbDir).filter(f => f.endsWith('.sql')).sort();

async function setupPg({ until } = {}) {
  const pg = new PGlite();
  for (const file of migrationFiles) {
    if (until && file >= until) break;
    await pg.exec(readFileSync(new URL(file, dbDir), 'utf8'));
  }
  const one = async (sql, ...params) => (await pg.query(sql, params)).rows[0];
  const all = async (sql, ...params) => (await pg.query(sql, params)).rows;
  const run = async (sql, ...params) => {
    const res = await pg.query(sql, params);
    return { rowCount: res.affectedRows ?? res.rows.length };
  };
  const transaction = async fn => {
    await pg.query('BEGIN');
    try {
      const value = await fn({ query: (s, p = []) => pg.query(s, p) });
      await pg.query('COMMIT');
      return value;
    } catch (error) {
      await pg.query('ROLLBACK');
      throw error;
    }
  };
  return { pg, one, all, run, transaction };
}

test('today boundary differs accurately across America/Los_Angeles, Europe/London, and Asia/Seoul', () => {
  // Winter UTC instant: 2026-12-10T01:30:00Z
  // LA (PST, UTC-8): 2026-12-09 17:30 -> 2026-12-09
  // London (GMT, UTC+0): 2026-12-10 01:30 -> 2026-12-10
  // Seoul (KST, UTC+9): 2026-12-10 10:30 -> 2026-12-10
  const winterUtc = new Date('2026-12-10T01:30:00Z');
  assert.equal(todayInTimeZone('America/Los_Angeles', winterUtc), '2026-12-09');
  assert.equal(todayInTimeZone('Europe/London', winterUtc), '2026-12-10');
  assert.equal(todayInTimeZone('Asia/Seoul', winterUtc), '2026-12-10');
  assert.equal(todayIn('America/Los_Angeles', winterUtc), '2026-12-09');

  // Summer UTC instant: 2026-06-15T23:30:00Z
  // LA (PDT, UTC-7): 2026-06-15 16:30 -> 2026-06-15
  // London (BST, UTC+1): 2026-06-16 00:30 -> 2026-06-16
  // Seoul (KST, UTC+9): 2026-06-16 08:30 -> 2026-06-16
  const summerUtc = new Date('2026-06-15T23:30:00Z');
  assert.equal(todayInTimeZone('America/Los_Angeles', summerUtc), '2026-06-15');
  assert.equal(todayInTimeZone('Europe/London', summerUtc), '2026-06-16');
  assert.equal(todayInTimeZone('Asia/Seoul', summerUtc), '2026-06-16');

  // Late afternoon UTC instant: 2026-12-10T16:30:00Z
  // LA: 2026-12-10 08:30, London: 2026-12-10 16:30, Seoul: 2026-12-11 01:30
  const afternoonUtc = new Date('2026-12-10T16:30:00Z');
  assert.equal(todayInTimeZone('America/Los_Angeles', afternoonUtc), '2026-12-10');
  assert.equal(todayInTimeZone('Europe/London', afternoonUtc), '2026-12-10');
  assert.equal(todayInTimeZone('Asia/Seoul', afternoonUtc), '2026-12-11');

  // Fallback chain: user -> browser -> workspace -> default
  assert.equal(resolveTimeZone({ userTimeZone: 'Europe/London', browserTimeZone: 'America/Los_Angeles', workspaceTimeZone: 'Asia/Seoul' }), 'Europe/London');
  assert.equal(resolveTimeZone({ userTimeZone: null, browserTimeZone: 'America/Los_Angeles', workspaceTimeZone: 'Asia/Seoul' }), 'America/Los_Angeles');
  assert.equal(resolveTimeZone({ userTimeZone: null, browserTimeZone: null, workspaceTimeZone: 'Europe/London' }), 'Europe/London');
  assert.equal(resolveTimeZone({ userTimeZone: 'Invalid/Zone', browserTimeZone: null, workspaceTimeZone: null }), DEFAULT_TIMEZONE);
});

test('all-day events stay date-only without shifting across timezones', () => {
  const allDayRow = {
    id: 'ev-allday',
    title: 'Company Offsite',
    all_day: true,
    start_date: '2026-12-10',
    end_date: '2026-12-12',
    start_at: null,
    end_at: null,
  };
  for (const tz of ['America/Los_Angeles', 'Europe/London', 'Asia/Seoul', 'Pacific/Auckland']) {
    const projected = projectEventToTimeZone(allDayRow, tz);
    assert.equal(projected.all_day, true);
    assert.equal(projected.start_date, '2026-12-10');
    assert.equal(projected.end_date, '2026-12-12');
    assert.equal(projected.start, '2026-12-10T00:00');
    assert.equal(projected.end, '2026-12-12T00:00');
    assert.equal(projected.start_at, null);
    assert.equal(projected.end_at, null);
  }
});

test('recurring events preserve local wall-clock time across DST transitions in LA and London', () => {
  // America/Los_Angeles Spring Forward: 2026-03-08 02:00 -> 03:00 (PST UTC-8 -> PDT UTC-7)
  const laSpring = repeatUtcEventRanges({
    startAt: zonedLocalToUtc('2026-03-01T09:00', 'America/Los_Angeles').toISOString(),
    endAt: zonedLocalToUtc('2026-03-01T10:00', 'America/Los_Angeles').toISOString(),
    allDay: false,
    frequency: 'weekly',
    count: 3,
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(laSpring.length, 3);
  assert.equal(laSpring[0].startAt, '2026-03-01T17:00:00.000Z'); // PST (UTC-8)
  assert.equal(laSpring[0].endAt, '2026-03-01T18:00:00.000Z');
  assert.equal(laSpring[1].startAt, '2026-03-08T16:00:00.000Z'); // PDT (UTC-7)
  assert.equal(laSpring[1].endAt, '2026-03-08T17:00:00.000Z');
  assert.equal(laSpring[2].startAt, '2026-03-15T16:00:00.000Z'); // PDT (UTC-7)
  assert.deepEqual(
    laSpring.map(r => utcToZonedLocal(r.startAt, 'America/Los_Angeles')),
    ['2026-03-01T09:00', '2026-03-08T09:00', '2026-03-15T09:00']
  );

  // America/Los_Angeles Fall Back: 2026-11-01 02:00 -> 01:00 (PDT UTC-7 -> PST UTC-8)
  const laFall = repeatUtcEventRanges({
    startAt: zonedLocalToUtc('2026-10-25T09:00', 'America/Los_Angeles').toISOString(),
    endAt: zonedLocalToUtc('2026-10-25T10:30', 'America/Los_Angeles').toISOString(),
    allDay: false,
    frequency: 'weekly',
    count: 2,
    timeZone: 'America/Los_Angeles',
  });
  assert.equal(laFall[0].startAt, '2026-10-25T16:00:00.000Z');
  assert.equal(laFall[1].startAt, '2026-11-01T17:00:00.000Z');
  assert.equal(laFall[1].endAt, '2026-11-01T18:30:00.000Z');

  // Europe/London Spring Forward: 2026-03-29 (GMT UTC+0 -> BST UTC+1)
  const londonSpring = repeatUtcEventRanges({
    startAt: zonedLocalToUtc('2026-03-22T09:00', 'Europe/London').toISOString(),
    endAt: zonedLocalToUtc('2026-03-22T10:00', 'Europe/London').toISOString(),
    allDay: false,
    frequency: 'weekly',
    count: 2,
    timeZone: 'Europe/London',
  });
  assert.equal(londonSpring[0].startAt, '2026-03-22T09:00:00.000Z');
  assert.equal(londonSpring[1].startAt, '2026-03-29T08:00:00.000Z');

  // Europe/London Fall Back: 2026-10-25 (BST UTC+1 -> GMT UTC+0)
  const londonFall = repeatUtcEventRanges({
    startAt: zonedLocalToUtc('2026-10-18T09:00', 'Europe/London').toISOString(),
    endAt: zonedLocalToUtc('2026-10-18T10:00', 'Europe/London').toISOString(),
    allDay: false,
    frequency: 'weekly',
    count: 2,
    timeZone: 'Europe/London',
  });
  assert.equal(londonFall[0].startAt, '2026-10-18T08:00:00.000Z');
  assert.equal(londonFall[1].startAt, '2026-10-25T09:00:00.000Z');

  // All-day weekly repeat across DST stays exact dates
  const allDayRepeat = repeatUtcEventRanges({
    startDate: '2026-03-01',
    endDate: '2026-03-02',
    allDay: true,
    frequency: 'weekly',
    count: 3,
    timeZone: 'America/Los_Angeles',
  });
  assert.deepEqual(
    allDayRepeat.map(r => [r.startDate, r.endDate]),
    [['2026-03-01', '2026-03-02'], ['2026-03-08', '2026-03-09'], ['2026-03-15', '2026-03-16']]
  );
});

test('migration 045 losslessly migrates existing KST timed events to UTC timestamptz and all-day events to date', async () => {
  const { pg, one, all } = await setupPg({ until: '045' });
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('u1', '민수')");
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('c1', '팀', 'u1', 'team')");
    await pg.query(
      `INSERT INTO events(id, calendar_id, title, start, "end", color, all_day)
       VALUES
         ('e-timed', 'c1', '오전 미팅', '2026-10-14T10:00', '2026-10-14T11:30', 'blue', false),
         ('e-allday', 'c1', '워크숍', '2026-10-15T00:00', '2026-10-17T00:00', 'sage', true)`
    );

    await pg.exec(readFileSync(new URL('045_timezones_and_event_utc_storage.sql', dbDir), 'utf8'));
    // Re-running migration 045 must be idempotent and never double-shift timestamps
    await pg.exec(readFileSync(new URL('045_timezones_and_event_utc_storage.sql', dbDir), 'utf8'));

    const timed = await one("SELECT start_at, end_at, start_date, end_date, all_day FROM events WHERE id = 'e-timed'");
    assert.equal(timed.all_day, false);
    assert.equal(new Date(timed.start_at).toISOString(), '2026-10-14T01:00:00.000Z');
    assert.equal(new Date(timed.end_at).toISOString(), '2026-10-14T02:30:00.000Z');
    assert.equal(timed.start_date, null);
    assert.equal(timed.end_date, null);

    const allDay = await one("SELECT start_at, end_at, to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date, all_day FROM events WHERE id = 'e-allday'");
    assert.equal(allDay.all_day, true);
    assert.equal(allDay.start_date, '2026-10-15');
    assert.equal(allDay.end_date, '2026-10-17');
    assert.equal(allDay.start_at, null);
    assert.equal(allDay.end_at, null);

    const ws = await one('SELECT timezone FROM workspaces LIMIT 1');
    assert.equal(ws.timezone, 'Asia/Seoul');
    const user = await one("SELECT timezone FROM users WHERE id = 'u1'");
    assert.equal(user.timezone, null);

    // CHECK constraint enforces valid shapes
    await assert.rejects(
      pg.query("INSERT INTO events(id, calendar_id, title, start, \"end\", start_date, end_date, color, all_day) VALUES('bad-1', 'c1', 'Bad', '2026-10-15T00:00', '2026-10-15T00:00', '2026-10-15', '2026-10-15', 'sage', true)")
    );
  } finally {
    await pg.close();
  }
});

test('invalid IANA timezones are rejected and workspace timezone updates are admin-only', async () => {
  const supported = getSupportedTimeZones();
  assert.ok(supported.includes('Asia/Seoul'));
  assert.ok(supported.includes('America/Los_Angeles'));
  assert.ok(supported.includes('Europe/London'));

  for (const bad of ['', '   ', 'KST', 'PST', '+09:00', 'Mars/Olympus', 'America/Fake_City', 'Asia/Seoul ', null, undefined, 123]) {
    assert.equal(isValidTimeZone(bad), false, `should reject ${String(bad)}`);
  }

  const { pg, one, all, transaction } = await setupPg();
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('admin', 'Admin'), ('member', 'Member'), ('guest', 'Guest')");
    await assert.rejects(
      createWorkspace({ transaction, userId: 'admin', name: 'Bad TZ', timezone: 'Mars/Olympus' }),
      err => err.status === 400
    );

    const ws = await createWorkspace({ transaction, userId: 'admin', name: 'LA Team', timezone: 'America/Los_Angeles' });
    assert.equal(ws.timezone, 'America/Los_Angeles');

    await pg.query("INSERT INTO workspace_members(workspace_id, user_id, role) VALUES($1, 'member', 'member'), ($1, 'guest', 'guest')", [ws.id]);

    // Member and guest cannot update workspace timezone
    await assert.rejects(
      updateWorkspace({ transaction, actorId: 'member', workspaceId: ws.id, timezone: 'Europe/London' }),
      err => err.status === 403
    );
    await assert.rejects(
      updateWorkspace({ transaction, actorId: 'guest', workspaceId: ws.id, timezone: 'Europe/London' }),
      err => err.status === 403
    );

    // Admin cannot set invalid timezone
    await assert.rejects(
      updateWorkspace({ transaction, actorId: 'admin', workspaceId: ws.id, timezone: '+09:00' }),
      err => err.status === 400
    );

    // Admin can update timezone to Europe/London
    await updateWorkspace({ transaction, actorId: 'admin', workspaceId: ws.id, timezone: 'Europe/London' });
    const detail = await getWorkspace({ one, all, userId: 'admin', workspaceId: ws.id });
    assert.equal(detail.workspace.timezone, 'Europe/London');
  } finally {
    await pg.close();
  }
});

test('customer share link period filter and HTML rendering use the workspace timezone', async () => {
  const { pg, one, all, transaction } = await setupPg();
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('owner', 'Owner')");
    const wsLa = await createWorkspace({ transaction, userId: 'owner', name: 'LA Studio', timezone: 'America/Los_Angeles' });
    const wsLondon = await createWorkspace({ transaction, userId: 'owner', name: 'London Studio', timezone: 'Europe/London' });

    await pg.query("INSERT INTO calendars(id, name, owner, slug, workspace_id) VALUES('cal-la', 'LA Cal', 'owner', 'la-cal', $1), ('cal-ldn', 'London Cal', 'owner', 'ldn-cal', $2)", [wsLa.id, wsLondon.id]);
    await pg.query("INSERT INTO members VALUES('cal-la', 'owner', 'owner'), ('cal-ldn', 'owner', 'owner')");

    // Insert the exact same UTC events into both calendars:
    // 1) ev-early: 2026-12-10T06:00Z..07:00Z -> Dec 9 22:00..23:00 PST in LA, Dec 10 06:00..07:00 GMT in London
    // 2) ev-late:  2026-12-11T02:00Z..03:00Z -> Dec 10 18:00..19:00 PST in LA, Dec 11 02:00..03:00 GMT in London
    // 3) ev-allday: 2026-12-10..2026-12-11 all-day
    for (const calId of ['cal-la', 'cal-ldn']) {
      await pg.query(
        `INSERT INTO events(id, calendar_id, title, start, "end", start_at, end_at, start_date, end_date, color, all_day)
         VALUES
           ($1, $4, 'Early UTC', '2026-12-10T06:00:00Z', '2026-12-10T07:00:00Z', '2026-12-10T06:00:00Z', '2026-12-10T07:00:00Z', NULL, NULL, 'blue', false),
           ($2, $4, 'Late UTC',  '2026-12-11T02:00:00Z', '2026-12-11T03:00:00Z', '2026-12-11T02:00:00Z', '2026-12-11T03:00:00Z', NULL, NULL, 'sage', false),
           ($3, $4, 'All Day 10', '2026-12-10T00:00', '2026-12-11T00:00', NULL, NULL, '2026-12-10', '2026-12-11', 'peach', true)`,
        [`${calId}-early`, `${calId}-late`, `${calId}-allday`, calId]
      );
    }

    const now = Date.parse('2026-12-01T00:00:00Z');
    const laLinkRes = await createShareLink({
      one, all, transaction, ident: 'cal-la', userId: 'owner', origin: 'https://moa.example', now,
      input: { label: 'LA Dec 10', filter_mode: 'all', range_start: '2026-12-10', range_end: '2026-12-10', expires_at: '2026-12-20T05:00:00Z' },
    });
    const ldnLinkRes = await createShareLink({
      one, all, transaction, ident: 'cal-ldn', userId: 'owner', origin: 'https://moa.example', now,
      input: { label: 'London Dec 10', filter_mode: 'all', range_start: '2026-12-10', range_end: '2026-12-10' },
    });

    const laToken = new URL(laLinkRes.url).pathname.split('/')[2];
    const ldnToken = new URL(ldnLinkRes.url).pathname.split('/')[2];
    const { link: laLink } = await loadCustomerLink({ one, token: laToken, now });
    const { link: ldnLink } = await loadCustomerLink({ one, token: ldnToken, now });
    assert.equal(laLink.workspace_timezone, 'America/Los_Angeles');
    assert.equal(ldnLink.workspace_timezone, 'Europe/London');

    const laEvents = await loadLinkEvents({ all, link: laLink, from: '2026-12-10', toExclusive: '2026-12-11' });
    assert.deepEqual(laEvents.map(e => e.title).sort(), ['All Day 10', 'Late UTC']);
    const laLate = laEvents.find(e => e.title === 'Late UTC');
    assert.equal(laLate.start, '2026-12-10T18:00');
    assert.equal(laLate.end, '2026-12-10T19:00');

    const ldnEvents = await loadLinkEvents({ all, link: ldnLink, from: '2026-12-10', toExclusive: '2026-12-11' });
    assert.deepEqual(ldnEvents.map(e => e.title).sort(), ['All Day 10', 'Early UTC']);
    const ldnEarly = ldnEvents.find(e => e.title === 'Early UTC');
    assert.equal(ldnEarly.start, '2026-12-10T06:00');

    // Rendered page uses workspace timezone for data-timezone, times, and expiry (2026-12-20T05:00Z = Dec 19 in LA, Dec 20 in KST!)
    const win = monthWindow(laLink, '2026-12', '2026-12-10');
    const html = renderCustomerSharePage({ link: laLink, events: laEvents, window: win, lang: 'en', origin: 'https://moa.example', today: '2026-12-10' });
    assert.match(html, /data-timezone="America\/Los_Angeles"/);
    assert.match(html, /18:00 – 19:00/);
    assert.match(html, /Dec 19, 2026/);
  } finally {
    await pg.close();
  }
});

test('.ics export emits UTC Z for timed events, VALUE=DATE for all-day, and workspace X-WR-TIMEZONE', async () => {
  const ics = formatIcsCalendar({
    name: 'LA Team Schedule',
    timeZone: 'America/Los_Angeles',
    dtstamp: '20261208T000000Z',
    events: [
      {
        id: 'timed-la',
        title: 'Client Visit',
        all_day: false,
        start_at: '2026-03-08T16:00:00.000Z', // 09:00 PDT
        end_at: '2026-03-08T17:30:00.000Z',   // 10:30 PDT
      },
      {
        id: 'allday-la',
        title: 'Site Prep',
        all_day: true,
        start_date: '2026-03-09',
        end_date: '2026-03-11',
      },
    ],
  });

  assert.match(ics, /X-WR-TIMEZONE:America\/Los_Angeles\r\n/);
  assert.doesNotMatch(ics, /X-WR-TIMEZONE:Asia\/Seoul/);
  assert.match(ics, /DTSTART:20260308T160000Z\r\n/);
  assert.match(ics, /DTEND:20260308T173000Z\r\n/);
  assert.match(ics, /DTSTART;VALUE=DATE:20260309\r\n/);
  assert.match(ics, /DTEND;VALUE=DATE:20260311\r\n/);

  // Round-trip parseIcs preserves exact UTC instants and all-day dates
  const parsed = parseIcs(ics, { defaultTimeZone: 'America/Los_Angeles' });
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].startAt, '2026-03-08T16:00:00.000Z');
  assert.equal(parsed[0].endAt, '2026-03-08T17:30:00.000Z');
  assert.equal(parsed[0].start, '2026-03-08T09:00');
  assert.equal(parsed[1].allDay, true);
  assert.equal(parsed[1].startDate, '2026-03-09');
  assert.equal(parsed[1].endDate, '2026-03-11');

  // WebCal feed loader picks up workspace timezone from DB
  const { pg, one, all, run, transaction } = await setupPg();
  try {
    await pg.query("INSERT INTO users(id, name) VALUES('u1', 'Owner')");
    const ws = await createWorkspace({ transaction, userId: 'u1', name: 'London Co', timezone: 'Europe/London' });
    await pg.query("INSERT INTO calendars(id, name, owner, slug, workspace_id) VALUES('c1', 'Ops', 'u1', 'ops', $1)", [ws.id]);
    await pg.query("INSERT INTO events(id, calendar_id, title, start, \"end\", start_at, end_at, color, all_day) VALUES('e1', 'c1', 'Standup', '2026-06-10T08:00:00Z', '2026-06-10T08:30:00Z', '2026-06-10T08:00:00Z', '2026-06-10T08:30:00Z', 'blue', false)");
    const feed = await rotateCalendarIcalFeed({ run, origin: 'https://moa.example', calendarId: 'c1', userId: 'u1' });
    const loaded = await loadCalendarEventsByFeedToken({ one, all, token: feed.token });
    assert.equal(loaded.timeZone, 'Europe/London');
    const feedIcs = formatIcsCalendar({ name: loaded.calendarName, events: loaded.events, timeZone: loaded.timeZone });
    assert.match(feedIcs, /X-WR-TIMEZONE:Europe\/London\r\n/);
    assert.match(feedIcs, /DTSTART:20260610T080000Z\r\n/);
  } finally {
    await pg.close();
  }

  // formatIcsEvent also supports non-KST naive inputs with timeZone parameter
  const singleIcs = formatIcsEvent({
    uid: 'single-ldn',
    title: 'Tea',
    start: '2026-07-01T15:00',
    end: '2026-07-01T16:00',
    allDay: false,
    timeZone: 'Europe/London',
  });
  assert.match(singleIcs, /DTSTART:20260701T140000Z\r\n/); // BST = UTC+1
});

test('daily briefings and reminders trigger in the user and workspace timezone rather than fixed KST', async () => {
  const { pg, all, run } = await setupPg();
  try {
    await pg.query("INSERT INTO users(id, name, timezone) VALUES('u-la', 'LA User', 'America/Los_Angeles')");
    await pg.query("INSERT INTO calendars(id, name, owner, slug) VALUES('c-la', 'LA Cal', 'u-la', 'la')");
    await pg.query("INSERT INTO members VALUES('c-la', 'u-la', 'owner')");
    await pg.query(
      "INSERT INTO daily_briefing_preferences(user_id, enabled, briefing_time, location_name, latitude, longitude) VALUES('u-la', true, '08:00', 'LA', 34.05, -118.24)"
    );

    // At 08:05 KST (2026-11-23T23:05:00Z), it is 15:05 in LA -> must NOT claim briefing
    await checkAndDispatchDailyBriefings({ all, run }, Date.parse('2026-11-23T23:05:00Z'));
    let pref = (await pg.query("SELECT last_sent_date FROM daily_briefing_preferences WHERE user_id='u-la'")).rows[0];
    assert.equal(pref.last_sent_date, null);

    // At 08:05 PST in LA (2026-11-24T16:05:00Z) -> MUST claim 2026-11-24
    const laParts = getDateAndTimeInTimeZone('America/Los_Angeles', Date.parse('2026-11-24T16:05:00Z'));
    assert.equal(laParts.dateStr, '2026-11-24');
    assert.equal(laParts.timeStr, '08:05');
    await checkAndDispatchDailyBriefings({ all, run }, Date.parse('2026-11-24T16:05:00Z'));
    pref = (await pg.query("SELECT last_sent_date FROM daily_briefing_preferences WHERE user_id='u-la'")).rows[0];
    assert.equal(pref.last_sent_date, '2026-11-24');

    // Reminder for a UTC timed event fires at exact start_at - reminder_minutes
    await pg.query(
      `INSERT INTO events(id, calendar_id, title, start, "end", start_at, end_at, color, all_day, reminder_enabled, reminder_minutes)
       VALUES('ev-rem', 'c-la', 'LA Call', '2026-11-24T17:00:00Z', '2026-11-24T18:00:00Z', '2026-11-24T17:00:00Z', '2026-11-24T18:00:00Z', 'blue', false, true, 10)`
    );
    await checkAndDispatchReminders({ all, run }, Date.parse('2026-11-24T16:51:00Z'));
    const logs = (await pg.query("SELECT event_id, due_time FROM reminder_dispatch_logs WHERE event_id='ev-rem'")).rows;
    assert.equal(logs.length, 1);
    assert.equal(logs[0].due_time, '2026-11-24T17:00:00.000Z_10');
  } finally {
    await pg.close();
  }
});

test('timezone settings UI, indicator badge, static asset routing, and en/ja translations are wired', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const appJs = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const pagesJs = readFileSync(new URL('../public-pages.mjs', import.meta.url), 'utf8');
  const serverJs = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');

  assert.match(html, /id="user-timezone-select"/);
  assert.match(html, /id="workspace-create-timezone"/);
  assert.match(html, /id="event-timezone-hint"/);
  assert.match(appJs, /id="workspace-timezone-select"/);
  assert.match(appJs, /id="calendar-tz-badge"/);
  assert.match(appJs, /withUtcEventPayload/);
  assert.doesNotMatch(appJs, /Korea \(KST\)/);
  assert.match(pagesJs, /'\/timezone\.js'/);
  assert.match(serverJs, /timezone:user\.timezone\|\|null/);
  assert.match(serverJs, /!isValidTimeZone\(nextTz\)/);
  assert.match(serverJs, /!isValidTimeZone\(b\.timezone\)/);

  for (const key of ['워크스페이스 시간대', '내 시간대', '올바른 시간대를 선택해 주세요.', '시간대를 저장했어요.', '워크스페이스 시간대를 저장했어요.']) {
    assert.ok(english[key], `missing English for ${key}`);
    assert.ok(japanese[key], `missing Japanese for ${key}`);
  }
  const enApp = translateSource(appJs, 'en');
  const jaApp = translateSource(appJs, 'ja');
  assert.ok(enApp.includes('Workspace time zone'));
  assert.ok(jaApp.includes('ワークスペースのタイムゾーン'));
});
