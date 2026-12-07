import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupLaneEvents, laneDrop, lanePeriod, renderAssigneeLanes } from '../public/assignee-lanes.js';
import { assigneeCopy } from '../public/translations.js';

const event = (id, start, end, assignee_id = null, all_day = false) => ({
  id, start, end, assignee_id, all_day, title: id,
});

test('assignee rows include unassigned and empty members, clip to the period and stack overlaps', () => {
  const members = [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }];
  const events = [
    event('early', '2026-12-06T23:30', '2026-12-07T01:30', 'one'),
    event('overlap', '2026-12-07T00:30', '2026-12-07T02:00', 'one'),
    event('next', '2026-12-07T01:30', '2026-12-07T03:00', 'one'),
    event('previous', '2026-12-06T00:00', '2026-12-07T00:00', 'one', true),
    event('unknown', '2026-12-07T23:00', '2026-12-08T02:00', 'former'),
  ];
  const rows = groupLaneEvents(members, events, lanePeriod('2026-12-07', false));
  assert.deepEqual(rows.map(lane => lane.id), [null, 'one', 'two']);
  assert.deepEqual(rows[1].events.map(item => [item.event.id, item.from, item.to, item.track]), [
    ['early', 0, 90, 0],
    ['overlap', 30, 120, 1],
    ['next', 90, 180, 0],
  ]);
  assert.deepEqual(rows[0].events.map(item => [item.event.id, item.to]), [['unknown', 1440]]);
  assert.deepEqual(rows[2].events, []);
});

test('lane drop keeps time on reassignment and preserves duration when moving within a lane', () => {
  const period = lanePeriod('2026-12-07', true);
  assert.equal(new Date(period.start).toISOString().slice(0, 10), '2026-12-06');
  const overnight = event('overnight', '2026-12-07T23:30', '2026-12-08T01:15', 'one');
  assert.deepEqual(laneDrop(overnight, 'two', 200, period), {
    assignee_id: 'two', start: overnight.start, end: overnight.end,
  });
  assert.equal(laneDrop(overnight, null, 0, period).assignee_id, null);
  assert.deepEqual(laneDrop(overnight, 'one', 23, period), {
    assignee_id: 'one', start: '2026-12-08T00:00', end: '2026-12-08T01:45',
  });
  assert.equal(laneDrop(overnight, 'one', 6, period), null);
  assert.equal(laneDrop(overnight, 'one', -5000, period), null);
  const allDay = event('leave', '2026-12-07T00:00', '2026-12-09T00:00', null, true);
  assert.deepEqual(laneDrop(allDay, null, 1450, period), {
    assignee_id: null, start: '2026-12-08T00:00', end: '2026-12-10T00:00',
  });
});

test('lane markup escapes calendar content and offers drags only for editable, synced events', () => {
  const html = renderAssigneeLanes({
    period: lanePeriod('2026-12-07', false),
    members: [{ id: 'user', name: '<script>' }],
    events: [
      event('<unsafe>', '2026-12-07T09:00', '2026-12-07T10:00', 'user'),
      { ...event('locked', '2026-12-07T10:00', '2026-12-07T11:00'), sync_pending: true },
    ],
    copy: assigneeCopy.ja, language: 'ja', editable: true, label: '担当者別の予定',
  });
  assert.match(html, /未割り当て/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /data-event="&lt;unsafe&gt;" data-lane-draggable/);
  assert.doesNotMatch(html, /data-event="locked" data-lane-draggable/);
});
