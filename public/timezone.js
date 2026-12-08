// Shared IANA timezone utilities for Moa Calendar (Node 22 + Browser ES modules).
// All timed events are stored as UTC instants (timestamptz) and projected into an IANA
// timezone for display and local date-boundary calculations. All-day events are stored
// as calendar dates (YYYY-MM-DD) without timezone conversion.

export const DEFAULT_TIMEZONE = 'Asia/Seoul';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;
const ISO_OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

let cachedSupportedList = null;
let cachedSupportedSet = null;
const formatterCache = new Map();

export function getSupportedTimeZones() {
  if (!cachedSupportedList) {
    let list = [];
    if (typeof Intl !== 'undefined' && typeof Intl.supportedValuesOf === 'function') {
      try {
        list = Intl.supportedValuesOf('timeZone');
      } catch {}
    }
    if (!list.length) list = [DEFAULT_TIMEZONE, 'America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
    cachedSupportedList = list.includes('UTC') ? [...list] : ['UTC', ...list];
    cachedSupportedSet = new Set(cachedSupportedList);
  }
  return cachedSupportedList;
}

export function isValidTimeZone(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value || trimmed.length > 100 || /[\x00-\x1f\x7f\s]/.test(trimmed)) return false;
  if (!cachedSupportedSet) getSupportedTimeZones();
  if (!cachedSupportedSet.has(trimmed)) return false;
  try {
    getPartsFormatter(trimmed);
    return true;
  } catch {
    return false;
  }
}

export function normalizeTimeZone(value, fallback = DEFAULT_TIMEZONE) {
  return isValidTimeZone(value) ? value : fallback;
}

export function getBrowserTimeZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? tz : null;
  } catch {
    return null;
  }
}

// Fallback chain: user personal timezone -> browser timezone -> workspace timezone -> default.
export function resolveTimeZone({ userTimeZone, browserTimeZone, workspaceTimeZone, fallback = DEFAULT_TIMEZONE } = {}) {
  if (isValidTimeZone(userTimeZone)) return userTimeZone;
  if (isValidTimeZone(browserTimeZone)) return browserTimeZone;
  if (isValidTimeZone(workspaceTimeZone)) return workspaceTimeZone;
  return normalizeTimeZone(fallback, DEFAULT_TIMEZONE);
}

function getPartsFormatter(timeZone) {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    if (formatterCache.size > 128) formatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function isValidDateString(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDaysToDateString(dateStr, days) {
  if (!isValidDateString(dateStr)) throw new RangeError('날짜를 확인해 주세요.');
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function getDatePartsInTimeZone(dateOrMs = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const tz = normalizeTimeZone(timeZone);
  const date = dateOrMs instanceof Date ? dateOrMs : new Date(dateOrMs);
  if (!Number.isFinite(date.getTime())) throw new RangeError('날짜와 시간을 확인해 주세요.');
  const parts = getPartsFormatter(tz).formatToParts(date);
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
  for (const p of parts) {
    if (p.type === 'year') year = Number(p.value);
    else if (p.type === 'month') month = Number(p.value);
    else if (p.type === 'day') day = Number(p.value);
    else if (p.type === 'hour') hour = Number(p.value) % 24;
    else if (p.type === 'minute') minute = Number(p.value);
    else if (p.type === 'second') second = Number(p.value);
  }
  const dateStr = `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
  const timeStr = `${pad2(hour)}:${pad2(minute)}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr,
    timeStr,
    localDateTime: `${dateStr}T${timeStr}`,
    minutesOfDay: hour * 60 + minute,
  };
}

export function todayInTimeZone(timeZone = DEFAULT_TIMEZONE, now = new Date()) {
  return getDatePartsInTimeZone(now, timeZone).dateStr;
}

// Returns the UTC offset in milliseconds (zoned wall-clock minus UTC) for a given UTC epoch ms.
export function getTimeZoneOffsetMs(utcMs, timeZone = DEFAULT_TIMEZONE) {
  const p = getDatePartsInTimeZone(utcMs, timeZone);
  const zonedAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  // Truncate sub-second precision on utcMs so offset is exact whole seconds/minutes.
  const roundedUtc = Math.floor(utcMs / 1000) * 1000;
  return zonedAsUtc - roundedUtc;
}

// Convert a wall-clock string ("YYYY-MM-DDTHH:mm" or "YYYY-MM-DDTHH:mm:ss") in an IANA timezone
// to a UTC Date. Uses RFC 5545 / Temporal "compatible" disambiguation for DST transitions:
//  - Fall-back (ambiguous wall time): chooses the first (earlier) occurrence.
//  - Spring-forward (non-existent gap): advances forward by the DST transition delta.
export function zonedLocalToUtc(localDateTimeStr, timeZone = DEFAULT_TIMEZONE) {
  if (typeof localDateTimeStr !== 'string') throw new RangeError('날짜와 시간을 확인해 주세요.');
  const tz = normalizeTimeZone(timeZone);
  const m = localDateTimeStr.match(LOCAL_DATETIME_RE);
  if (!m) throw new RangeError('날짜와 시간을 확인해 주세요.');
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const hh = Number(m[4]), mm = Number(m[5]), ss = Number(m[6] || 0);
  const wallAsUtc = Date.UTC(y, mo - 1, d, hh, mm, ss);
  const check = new Date(wallAsUtc);
  if (
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== mo - 1 ||
    check.getUTCDate() !== d ||
    check.getUTCHours() !== hh ||
    check.getUTCMinutes() !== mm ||
    check.getUTCSeconds() !== ss
  ) {
    throw new RangeError('날짜와 시간을 확인해 주세요.');
  }

  // Probe offsets before and after to resolve both ambiguous and gap wall times cleanly.
  const offsetBefore = getTimeZoneOffsetMs(wallAsUtc - 12 * 3600_000, tz);
  const offsetAfter = getTimeZoneOffsetMs(wallAsUtc + 12 * 3600_000, tz);

  const candBefore = wallAsUtc - offsetBefore;
  const candAfter = wallAsUtc - offsetAfter;

  const matchesWall = utcMs => {
    const p = getDatePartsInTimeZone(utcMs, tz);
    return p.year === y && p.month === mo && p.day === d && p.hour === hh && p.minute === mm && p.second === ss;
  };

  if (candBefore === candAfter) {
    // No DST change nearby; verify directly in case of a distant offset jump.
    const direct = wallAsUtc - getTimeZoneOffsetMs(candBefore, tz);
    return new Date(direct);
  }

  const beforeValid = matchesWall(candBefore);
  const afterValid = matchesWall(candAfter);

  if (beforeValid && afterValid) {
    // Ambiguous fall-back time: choose the earlier instant (Temporal "compatible").
    return new Date(Math.min(candBefore, candAfter));
  }
  if (beforeValid) return new Date(candBefore);
  if (afterValid) return new Date(candAfter);

  // Spring-forward gap: wall time does not exist; shift forward by the gap using pre-transition offset.
  return new Date(candBefore);
}

// Convert a UTC Date, epoch ms, or ISO string (with Z/offset) into "YYYY-MM-DDTHH:mm" in timeZone.
export function utcToZonedLocal(utcValue, timeZone = DEFAULT_TIMEZONE) {
  const date = utcValue instanceof Date ? utcValue : new Date(utcValue);
  if (!Number.isFinite(date.getTime())) throw new RangeError('날짜와 시간을 확인해 주세요.');
  return getDatePartsInTimeZone(date, timeZone).localDateTime;
}

// Parse either an explicit UTC/offset ISO timestamp or a naive wall-clock datetime in timeZone.
export function parseToUtcDate(value, timeZone = DEFAULT_TIMEZONE) {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) throw new RangeError('날짜와 시간을 확인해 주세요.');
    return new Date(value.getTime());
  }
  if (typeof value !== 'string' || !value.trim()) throw new RangeError('날짜와 시간을 확인해 주세요.');
  const trimmed = value.trim();
  if (ISO_OFFSET_RE.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) throw new RangeError('날짜와 시간을 확인해 주세요.');
    return new Date(ms);
  }
  return zonedLocalToUtc(trimmed, timeZone);
}

export function hasExplicitOffset(value) {
  return typeof value === 'string' && ISO_OFFSET_RE.test(value.trim());
}

// Return UTC bounds [startUtc, endUtc) for a [startDate, endDateExclusive) date window in timeZone.
export function dayRangeUtc(startDateStr, endDateExclusiveStr, timeZone = DEFAULT_TIMEZONE) {
  const tz = normalizeTimeZone(timeZone);
  const startUtc = startDateStr ? zonedLocalToUtc(`${startDateStr}T00:00`, tz) : null;
  const endUtc = endDateExclusiveStr ? zonedLocalToUtc(`${endDateExclusiveStr}T00:00`, tz) : null;
  return {
    startUtc,
    endUtc,
    startIso: startUtc ? startUtc.toISOString() : null,
    endIso: endUtc ? endUtc.toISOString() : null,
  };
}

// Format a local wall-clock timestamp with its exact numeric offset in timeZone, e.g. "2026-10-01T00:00:00+09:00".
export function formatZonedIsoOffset(localDateTimeStr, timeZone = DEFAULT_TIMEZONE) {
  const tz = normalizeTimeZone(timeZone);
  const utc = zonedLocalToUtc(localDateTimeStr, tz);
  const offsetMin = Math.round(getTimeZoneOffsetMs(utc.getTime(), tz) / 60000);
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = pad2(Math.floor(abs / 60));
  const mm = pad2(abs % 60);
  const base = localDateTimeStr.length === 16 ? `${localDateTimeStr}:00` : localDateTimeStr;
  return `${base}${sign}${hh}:${mm}`;
}

export function formatOffsetLabel(timeZone = DEFAULT_TIMEZONE, date = new Date()) {
  const tz = normalizeTimeZone(timeZone);
  const offsetMin = Math.round(getTimeZoneOffsetMs(date.getTime(), tz) / 60000);
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  return `UTC${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

export function formatTimeZoneOptionLabel(timeZone, date = new Date()) {
  const tz = normalizeTimeZone(timeZone);
  return `${tz.replace(/_/g, ' ')} (${formatOffsetLabel(tz, date)})`;
}

export function formatDateValue(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const s = String(value);
  return DATE_RE.test(s.slice(0, 10)) ? s.slice(0, 10) : null;
}

// Project a DB/API event row into display wall-clock `start`/`end` in `timeZone`
// while preserving canonical UTC (`start_at`/`end_at`) and all-day (`start_date`/`end_date`) fields.
export function projectEventToTimeZone(ev, timeZone = DEFAULT_TIMEZONE) {
  if (!ev) return ev;
  const tz = normalizeTimeZone(timeZone);
  const allDay = Boolean(ev.all_day ?? ev.allDay);
  if (allDay) {
    const startDate = formatDateValue(ev.start_date) || (typeof ev.start === 'string' ? ev.start.slice(0, 10) : null);
    const endDate = formatDateValue(ev.end_date) || (typeof ev.end === 'string' ? ev.end.slice(0, 10) : null);
    return {
      ...ev,
      all_day: true,
      start_at: null,
      end_at: null,
      start_date: startDate,
      end_date: endDate,
      start: startDate ? `${startDate}T00:00` : ev.start,
      end: endDate ? `${endDate}T00:00` : ev.end,
    };
  }
  const startAtDate = ev.start_at ? new Date(ev.start_at) : (hasExplicitOffset(ev.start) ? new Date(ev.start) : null);
  const endAtDate = ev.end_at ? new Date(ev.end_at) : (hasExplicitOffset(ev.end) ? new Date(ev.end) : null);
  if (startAtDate && endAtDate && Number.isFinite(startAtDate.getTime()) && Number.isFinite(endAtDate.getTime())) {
    return {
      ...ev,
      all_day: false,
      start_at: startAtDate.toISOString(),
      end_at: endAtDate.toISOString(),
      start_date: null,
      end_date: null,
      start: utcToZonedLocal(startAtDate, tz),
      end: utcToZonedLocal(endAtDate, tz),
    };
  }
  return ev;
}
