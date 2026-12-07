const MINUTE = 60_000;
const DAY = 24 * 60;
const MIN_CARD_WIDTH = 76;
const timestamp = value => Date.parse(value + 'Z');
const dateTime = value => new Date(value).toISOString().slice(0, 16);
const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

export function lanePeriod(selected, weekly) {
  const selectedDay = timestamp(selected + 'T00:00');
  const offset = weekly ? new Date(selectedDay).getUTCDay() : 0;
  return { start: selectedDay - offset * DAY * MINUTE, days: weekly ? 7 : 1, offset, dayWidth: weekly ? 960 : 1440 };
}

export function groupLaneEvents(members, events, { start, days, dayWidth }) {
  const lanes = new Map([[null, { id: null, events: [], trackEnds: [] }]]);
  for (const { id, name } of members) lanes.set(id, { id, name, events: [], trackEnds: [] });
  const duration = days * DAY;
  const minCardMinutes = MIN_CARD_WIDTH / dayWidth * DAY;
  const visible = events.map(event => ({
    event,
    from: Math.max(0, (timestamp(event.start) - start) / MINUTE),
    to: Math.min(duration, (timestamp(event.end) - start) / MINUTE),
  })).filter(item => item.from < item.to).sort((a, b) => a.from - b.from || b.to - a.to);
  for (const item of visible) {
    const lane = lanes.get(item.event.assignee_id) || lanes.get(null);
    const left = Math.min(item.from, duration - minCardMinutes);
    const right = Math.max(item.to, left + minCardMinutes);
    let track = lane.trackEnds.findIndex(end => end <= left);
    if (track < 0) track = lane.trackEnds.length;
    lane.trackEnds[track] = right;
    lane.events.push({ ...item, left, right, track });
  }
  return [...lanes.values()];
}

export function laneDrop(event, assigneeId, deltaMinutes, period) {
  if (assigneeId !== (event.assignee_id ?? null)) {
    return { assignee_id: assigneeId, start: event.start, end: event.end };
  }
  const step = event.all_day ? DAY : 15;
  const delta = Math.round(deltaMinutes / step) * step * MINUTE;
  if (!delta) return null;
  const start = timestamp(event.start) + delta;
  const end = timestamp(event.end) + delta;
  if (end <= period.start || start >= period.start + period.days * DAY * MINUTE) return null;
  return { assignee_id: assigneeId, start: dateTime(start), end: dateTime(end) };
}

export function renderAssigneeLanes({ period, members, events, copy, language, editable, label }) {
  const { start, days, dayWidth } = period;
  const width = dayWidth * days;
  const duration = days * DAY;
  const step = days === 1 ? 2 : 4;
  const locale = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
  const hours = Array.from({ length: 24 / step }, (_, h) =>
    `<span>${String(h * step).padStart(2, '0')}:00</span>`).join('');
  const headers = Array.from({ length: days }, (_, i) => `
    <div class="assignee-day">
      <strong>${escape(locale.format(start + i * DAY * MINUTE))}</strong>
      <div class="assignee-hours">${hours}</div>
    </div>`).join('');
  const rows = groupLaneEvents(members, events, period).map(lane => {
    const items = lane.events.map(({ event, left, right, track }) => {
      const canDrag = editable && !event.sync_pending;
      const time = event.all_day ? copy.allDay : event.start.slice(11) + '–' + event.end.slice(11);
      const title = escape(event.title + ' · ' + time);
      const cancelled = event.is_cancelled ? ' assignee-event-cancelled' : '';
      return `
        <button class="assignee-event${cancelled}" type="button" data-event="${escape(event.id)}"${canDrag ? ' data-lane-draggable' : ''}
          title="${title}" aria-label="${title}"
          style="--event-left:${left / duration * 100}%;--event-width:${(right - left) / duration * 100}%;--event-track:${track}">
          ${canDrag ? '<span class="assignee-drag-handle" aria-hidden="true">⠿</span>' : ''}
          <span class="assignee-event-title">${escape(event.title)}</span>
        </button>`;
    }).join('');
    const name = escape(lane.name ?? copy.unassigned);
    return `
      <div class="assignee-row" data-lane-row="${escape(lane.id ?? '')}">
        <div class="assignee-lane-label" title="${name}">${name}</div>
        <div class="assignee-track" style="--track-count:${Math.max(1, lane.trackEnds.length)}">${items}</div>
      </div>`;
  }).join('');
  return `
    <div class="assignee-timeline" role="region" aria-label="${escape(label)}" tabindex="0">
      <div class="assignee-grid" style="--axis-width:${width}px;--day-width:${dayWidth}px;--tick-width:${dayWidth * step / 24}px">
        <div class="assignee-row assignee-header">
          <div class="assignee-lane-label">${escape(copy.assignee)}</div>
          <div class="assignee-dates">${headers}</div>
        </div>
        ${rows}
      </div>
    </div>`;
}

export function bindLaneDrag(timeline, events, period, onDrop) {
  let drag;
  let suppressClickUntil = 0;
  const findRow = (x, y) => {
    const row = document.elementFromPoint(x, y)?.closest('[data-lane-row]');
    return row && timeline.contains(row) ? row : null;
  };

  function updateTarget() {
    const row = findRow(drag.x, drag.y);
    if (row === drag.row) return;
    drag.row?.classList.remove('assignee-drop-target');
    row?.classList.add('assignee-drop-target');
    drag.row = row;
  }

  function edgeScroll() {
    if (!drag || !timeline.isConnected) return;
    const bounds = timeline.getBoundingClientRect();
    const trackEdge = bounds.left + timeline.querySelector('.assignee-lane-label').offsetWidth;
    if (drag.x > bounds.right - 36 && drag.x <= bounds.right) timeline.scrollLeft += 10;
    if (drag.x < trackEdge + 28 && drag.x >= trackEdge) timeline.scrollLeft -= 10;
    updateTarget();
    drag.frame = requestAnimationFrame(edgeScroll);
  }

  function finish(pointer, cancelled) {
    if (!drag || drag.id !== pointer.pointerId) return;
    const { active, card, originX, scrollStart, frame, event } = drag;
    const row = active && !cancelled ? findRow(pointer.clientX, pointer.clientY) : null;
    const trackWidth = row?.querySelector('.assignee-track').offsetWidth;
    cancelAnimationFrame(frame);
    drag.row?.classList.remove('assignee-drop-target');
    card.classList.remove('assignee-dragging');
    drag = null;
    if (timeline.hasPointerCapture(pointer.pointerId)) timeline.releasePointerCapture(pointer.pointerId);
    if (!active) return;
    suppressClickUntil = performance.now() + 450;
    if (!row || !trackWidth) return;
    const movedPixels = pointer.clientX - originX + timeline.scrollLeft - scrollStart;
    const update = laneDrop(event, row.dataset.laneRow || null, movedPixels / trackWidth * period.days * DAY, period);
    if (update) onDrop(event, update);
  }

  timeline.addEventListener('pointerdown', pointer => {
    if (drag || pointer.button !== 0 || !pointer.isPrimary) return;
    suppressClickUntil = 0;
    const card = pointer.target.closest('[data-lane-draggable]');
    if (!card || (pointer.pointerType !== 'mouse' && !pointer.target.closest('.assignee-drag-handle'))) return;
    const event = events.find(item => item.id === card.dataset.event);
    if (!event) return;
    drag = {
      id: pointer.pointerId, event, card, scrollStart: timeline.scrollLeft,
      originX: pointer.clientX, originY: pointer.clientY, active: false,
    };
  });
  timeline.addEventListener('pointermove', pointer => {
    if (!drag || drag.id !== pointer.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(pointer.clientX - drag.originX, pointer.clientY - drag.originY) < 6) return;
      drag.active = true;
      timeline.setPointerCapture(pointer.pointerId);
      drag.card.classList.add('assignee-dragging');
      drag.frame = requestAnimationFrame(edgeScroll);
    }
    drag.x = pointer.clientX;
    drag.y = pointer.clientY;
    updateTarget();
  });
  timeline.addEventListener('pointerleave', () => { if (!drag?.active) drag = null; });
  timeline.addEventListener('pointerup', pointer => finish(pointer, false));
  timeline.addEventListener('pointercancel', pointer => finish(pointer, true));
  timeline.addEventListener('lostpointercapture', pointer => {
    if (pointer.target === timeline) finish(pointer, true);
  });
  timeline.addEventListener('click', event => {
    if (event.detail && performance.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}
