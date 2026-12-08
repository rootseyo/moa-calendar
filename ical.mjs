// iCalendar (RFC 5545) parser and generator for Moa Calendar / iCloud CalDAV
import {
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  normalizeTimeZone,
  zonedLocalToUtc,
  utcToZonedLocal,
  parseToUtcDate,
  formatDateValue,
} from './public/timezone.js';

export function escapeIcsText(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

export function unescapeIcsText(str = '') {
  return String(str)
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

// Fold lines according to RFC 5545 (max 75 octets per line, continuation starts with space)
export function foldIcsLine(line) {
  const buf = Buffer.from(line, 'utf8');
  if (buf.length <= 75) return line;

  const chunks = [];
  let currentStart = 0;
  let maxLen = 75;

  while (currentStart < buf.length) {
    let take = Math.min(maxLen, buf.length - currentStart);
    // Avoid splitting in the middle of a multi-byte UTF-8 sequence
    while (take > 0 && (buf[currentStart + take] & 0xc0) === 0x80) {
      take--;
    }
    chunks.push(buf.subarray(currentStart, currentStart + take).toString('utf8'));
    currentStart += take;
    maxLen = 74; // Account for the leading space on continuation lines
  }
  return chunks.join('\r\n ');
}

// Parse ISO 8601 duration (e.g. PT1H, P1D, PT30M) to milliseconds
export function parseIcsDuration(durationStr) {
  if (!durationStr || typeof durationStr !== 'string') return 0;
  const match = durationStr.match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i);
  if (!match) return 0;
  const sign = match[1] === '-' ? -1 : 1;
  const weeks = Number(match[2] || 0);
  const days = Number(match[3] || 0);
  const hours = Number(match[4] || 0);
  const minutes = Number(match[5] || 0);
  const seconds = Number(match[6] || 0);
  return sign * ((((weeks * 7 + days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

// Parse an iCal date or datetime string into local time in `defaultTimeZone`, UTC ISO, and allDay flag.
export function parseIcsDate(value, params = {}, defaultTimeZone = DEFAULT_TIMEZONE) {
  const tz = normalizeTimeZone(defaultTimeZone);
  const isDate = params.VALUE?.toUpperCase() === 'DATE' || /^\d{8}$/.test(value.trim());
  const str = value.trim();

  if (isDate) {
    const m = str.match(/^(\d{4})(\d{2})(\d{2})/);
    if (!m) return null;
    const rawDate = `${m[1]}-${m[2]}-${m[3]}`;
    return {
      dateTimeStr: `${rawDate}T00:00`,
      allDay: true,
      rawDate,
      utcIso: null,
    };
  }

  // Timed value: YYYYMMDDTHHmmSS or YYYYMMDDTHHmmSSZ
  const match = str.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?/i);
  if (!match) return null;

  const [, y, m, d, hh, mm, ss = '00', isUtc] = match;

  if (isUtc) {
    const ms = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
    const utcDate = new Date(ms);
    return {
      dateTimeStr: utcToZonedLocal(utcDate, tz),
      allDay: false,
      utcIso: utcDate.toISOString(),
    };
  }

  const localStr = `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
  const tzid = params.TZID?.replace(/^["']|["']$/g, '');
  if (tzid) {
    const tzLower = tzid.toLowerCase();
    const mappedTz = tzLower === 'kst' ? 'Asia/Seoul' : tzLower === 'jst' ? 'Asia/Tokyo' : tzid;
    try {
      const utcDate = isValidTimeZone(mappedTz)
        ? zonedLocalToUtc(localStr, mappedTz)
        : (() => {
          // Support legacy IANA aliases recognized by Intl even if non-canonical
          new Intl.DateTimeFormat('en-US', { timeZone: mappedTz });
          const wallAsUtc = Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));
          const fmt = new Intl.DateTimeFormat('en-CA', {
            timeZone: mappedTz,
            year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit',
            hourCycle: 'h23',
          });
          const parts = fmt.formatToParts(new Date(wallAsUtc));
          const getP = type => Number(parts.find(p => p.type === type)?.value || 0);
          const localMs = Date.UTC(getP('year'), getP('month') - 1, getP('day'), getP('hour') % 24, getP('minute'), getP('second'));
          return new Date(wallAsUtc + (wallAsUtc - localMs));
        })();
      return {
        dateTimeStr: utcToZonedLocal(utcDate, tz),
        allDay: false,
        utcIso: utcDate.toISOString(),
      };
    } catch {
      const fallbackUtc = zonedLocalToUtc(localStr, tz);
      return {
        dateTimeStr: `${y}-${m}-${d}T${hh}:${mm}`,
        allDay: false,
        utcIso: fallbackUtc.toISOString(),
      };
    }
  }

  // Floating time: treat as wall-clock in defaultTimeZone
  const floatingUtc = zonedLocalToUtc(localStr, tz);
  return {
    dateTimeStr: `${y}-${m}-${d}T${hh}:${mm}`,
    allDay: false,
    utcIso: floatingUtc.toISOString(),
  };
}

// Shift a YYYY-MM-DD string by N days
function shiftDayString(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

// Shift a YYYY-MM-DDTHH:mm string by N minutes
function shiftMinuteString(dateTimeStr, minutes) {
  const [datePart, timePart] = dateTimeStr.split('T');
  const [y, m, d] = datePart.split('-').map(Number);
  const [hh, mm] = timePart.split(':').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, hh, mm + minutes));
  return dt.toISOString().slice(0, 16);
}

// Parse raw .ics string into structured VEVENT objects
export function parseIcs(icsText, { defaultTimeZone = DEFAULT_TIMEZONE } = {}) {
  if (!icsText || typeof icsText !== 'string') return [];

  // 1. Unfold lines
  const unfolded = icsText.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const events = [];
  let inVEvent = false;
  let currentProps = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line === 'BEGIN:VEVENT') {
      inVEvent = true;
      currentProps = [];
      continue;
    }

    if (line === 'END:VEVENT') {
      if (inVEvent) {
        const ev = processVEventProps(currentProps, defaultTimeZone);
        if (ev) events.push(ev);
      }
      inVEvent = false;
      continue;
    }

    if (inVEvent) {
      currentProps.push(rawLine);
    }
  }

  return events;
}

function processVEventProps(lines, defaultTimeZone = DEFAULT_TIMEZONE) {
  const propMap = new Map();

  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;

    const keyPart = line.slice(0, colonIdx);
    const valuePart = line.slice(colonIdx + 1);

    const semicolonIdx = keyPart.indexOf(';');
    let name = keyPart;
    const params = {};

    if (semicolonIdx !== -1) {
      name = keyPart.slice(0, semicolonIdx).toUpperCase();
      const rawParams = keyPart.slice(semicolonIdx + 1);
      const paramMatches = rawParams.matchAll(/([A-Z0-9-]+)=(?:"([^"]*)"|([^;]+))/gi);
      for (const m of paramMatches) {
        params[m[1].toUpperCase()] = m[2] !== undefined ? m[2] : m[3];
      }
    } else {
      name = name.toUpperCase();
    }

    if (!propMap.has(name)) propMap.set(name, []);
    propMap.get(name).push({ params, value: valuePart });
  }

  const getProp = name => propMap.get(name)?.[0];

  const uid = getProp('UID')?.value?.trim();
  if (!uid) return null;

  const status = (getProp('STATUS')?.value || 'CONFIRMED').toUpperCase().trim();
  if (status === 'CANCELLED') {
    return { uid, status: 'CANCELLED' };
  }

  const dtstartProp = getProp('DTSTART');
  if (!dtstartProp) return null;

  const startParsed = parseIcsDate(dtstartProp.value, dtstartProp.params, defaultTimeZone);
  if (!startParsed) return null;

  let { dateTimeStr: start, allDay, rawDate: rawStartDate, utcIso: startAt } = startParsed;
  let end = null;
  let endAt = null;
  let rawEndDate = null;

  const dtendProp = getProp('DTEND');
  const durationProp = getProp('DURATION');

  if (dtendProp) {
    const endParsed = parseIcsDate(dtendProp.value, dtendProp.params, defaultTimeZone);
    if (endParsed) {
      end = endParsed.dateTimeStr;
      endAt = endParsed.utcIso || null;
      rawEndDate = endParsed.rawDate || null;
    }
  } else if (durationProp) {
    const ms = parseIcsDuration(durationProp.value);
    if (ms > 0) {
      if (allDay) {
        const days = Math.max(1, Math.round(ms / (24 * 3600 * 1000)));
        rawEndDate = shiftDayString(rawStartDate || start.slice(0, 10), days);
        end = `${rawEndDate}T00:00`;
      } else if (startAt) {
        const endDate = new Date(Date.parse(startAt) + ms);
        endAt = endDate.toISOString();
        end = utcToZonedLocal(endDate, defaultTimeZone);
      } else {
        const mins = Math.max(1, Math.round(ms / (60 * 1000)));
        end = shiftMinuteString(start, mins);
      }
    }
  }

  // Handle missing or invalid end time
  if (allDay) {
    const sDate = rawStartDate || start.slice(0, 10);
    if (!rawEndDate && end) rawEndDate = end.slice(0, 10);
    if (!rawEndDate || rawEndDate <= sDate) {
      rawEndDate = shiftDayString(sDate, 1);
    }
    end = `${rawEndDate}T00:00`;
    startAt = null;
    endAt = null;
  } else {
    if (!startAt) startAt = zonedLocalToUtc(start, defaultTimeZone).toISOString();
    if (!endAt || Date.parse(endAt) <= Date.parse(startAt)) {
      const endDate = new Date(Date.parse(startAt) + 60 * 60 * 1000);
      endAt = endDate.toISOString();
      end = utcToZonedLocal(endDate, defaultTimeZone);
    }
  }

  const rawSummary = getProp('SUMMARY')?.value || '';
  const title = unescapeIcsText(rawSummary).trim().slice(0, 100) || '(제목 없음)';

  const rawDesc = getProp('DESCRIPTION')?.value || '';
  let notes = unescapeIcsText(rawDesc).trim().slice(0, 2000);

  const rawLoc = getProp('LOCATION')?.value || '';
  const location = unescapeIcsText(rawLoc).trim();
  if (location && !notes.includes(location)) {
    notes = notes ? `${notes}\n[장소] ${location}`.slice(0, 2000) : `[장소] ${location}`.slice(0, 2000);
  }

  const rrule = getProp('RRULE')?.value || null;
  const recurrenceId = getProp('RECURRENCE-ID')?.value || null;
  const sequence = Number(getProp('SEQUENCE')?.value || 0);

  return {
    uid,
    title,
    start,
    end,
    startAt,
    endAt,
    startDate: allDay ? (rawStartDate || start.slice(0, 10)) : null,
    endDate: allDay ? (rawEndDate || end.slice(0, 10)) : null,
    allDay,
    notes,
    location,
    status,
    rrule,
    recurrenceId,
    sequence,
  };
}

function toIcsUtcString(date) {
  return date.toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
}

function resolveTimedUtcPair({ start, end, startAt, endAt, timeZone = DEFAULT_TIMEZONE }) {
  const tz = normalizeTimeZone(timeZone);
  const s = startAt ? parseToUtcDate(startAt, tz) : parseToUtcDate(start, tz);
  const e = endAt ? parseToUtcDate(endAt, tz) : parseToUtcDate(end, tz);
  return { startUtc: toIcsUtcString(s), endUtc: toIcsUtcString(e) };
}

// Format a DWM event into an RFC 5545 VCALENDAR / VEVENT string
export function formatIcsEvent({
  uid,
  title,
  start,
  end,
  startAt,
  endAt,
  startDate,
  endDate,
  allDay = false,
  notes = '',
  location = '',
  sequence = 0,
  dtstamp,
  timeZone = DEFAULT_TIMEZONE,
}) {
  const stamp = dtstamp || new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  let domain = 'moa-calendar.local';
  try { if (process.env.APP_URL) domain = new URL(process.env.APP_URL).hostname || domain; } catch {}
  const cleanUid = uid || `moa-${Date.now()}-${Math.random().toString(36).slice(2)}@${domain}`;
  const cleanTitle = escapeIcsText(title || '(제목 없음)');
  const cleanNotes = escapeIcsText(notes || '');
  const cleanLocation = escapeIcsText(location || '');

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Moa Calendar//DWM//KO',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${cleanUid}`,
    `DTSTAMP:${stamp}`,
    `SEQUENCE:${sequence}`,
    'STATUS:CONFIRMED',
    `SUMMARY:${cleanTitle}`,
  ];

  if (cleanLocation) {
    lines.push(`LOCATION:${cleanLocation}`);
  }
  if (cleanNotes) {
    lines.push(`DESCRIPTION:${cleanNotes}`);
  }

  if (allDay) {
    const sRaw = formatDateValue(startDate) || String(start).slice(0, 10);
    let eRaw = formatDateValue(endDate) || String(end).slice(0, 10);
    if (!eRaw || eRaw <= sRaw) {
      eRaw = shiftDayString(sRaw, 1);
    }
    lines.push(`DTSTART;VALUE=DATE:${sRaw.replace(/-/g, '')}`);
    lines.push(`DTEND;VALUE=DATE:${eRaw.replace(/-/g, '')}`);
  } else {
    const { startUtc, endUtc } = resolveTimedUtcPair({ start, end, startAt, endAt, timeZone });
    lines.push(`DTSTART:${startUtc}`);
    lines.push(`DTEND:${endUtc}`);
  }

  lines.push('END:VEVENT');
  lines.push('END:VCALENDAR');

  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

// Format multiple events into a single RFC 5545 VCALENDAR string (e.g. for shared schedule export)
export function formatIcsCalendar({ name = '모아 캘린더', events = [], dtstamp, timeZone = DEFAULT_TIMEZONE } = {}) {
  const tz = normalizeTimeZone(timeZone);
  const stamp = dtstamp || new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  let domain = 'moa-calendar.local';
  try { if (process.env.APP_URL) domain = new URL(process.env.APP_URL).hostname || domain; } catch {}

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Moa Calendar//DWM//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(name || '모아 캘린더')}`,
    `X-WR-TIMEZONE:${tz}`,
  ];

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const allDay = Boolean(ev?.all_day ?? ev?.allDay);
    const hasAllDayRange = allDay && (ev?.start_date || ev?.startDate || ev?.start) && (ev?.end_date || ev?.endDate || ev?.end);
    const hasTimedRange = !allDay && (ev?.start_at || ev?.startAt || ev?.start) && (ev?.end_at || ev?.endAt || ev?.end);
    if (!ev || (!hasAllDayRange && !hasTimedRange)) continue;
    const cleanUid = ev.uid || ev.id ? `${String(ev.uid || ev.id).replace(/[^a-zA-Z0-9._@-]/g, '')}@${domain}` : `moa-${Date.now()}-${i}@${domain}`;
    const cleanTitle = escapeIcsText(ev.title || '(제목 없음)');
    const cleanNotes = escapeIcsText(ev.notes || '');
    const cleanLocation = escapeIcsText(ev.location || '');

    lines.push('BEGIN:VEVENT');
    lines.push(`UID:${cleanUid}`);
    lines.push(`DTSTAMP:${stamp}`);
    lines.push(`SEQUENCE:${Number(ev.sequence || 0)}`);
    lines.push('STATUS:CONFIRMED');
    lines.push(`SUMMARY:${cleanTitle}`);
    if (cleanLocation) lines.push(`LOCATION:${cleanLocation}`);
    if (cleanNotes) lines.push(`DESCRIPTION:${cleanNotes}`);
    if (ev.category) lines.push(`CATEGORIES:${escapeIcsText(ev.category)}`);

    if (allDay) {
      const sRaw = formatDateValue(ev.start_date ?? ev.startDate) || String(ev.start).slice(0, 10);
      let eRaw = formatDateValue(ev.end_date ?? ev.endDate) || String(ev.end).slice(0, 10);
      if (!eRaw || eRaw <= sRaw) {
        eRaw = shiftDayString(sRaw, 1);
      }
      lines.push(`DTSTART;VALUE=DATE:${sRaw.replace(/-/g, '')}`);
      lines.push(`DTEND;VALUE=DATE:${eRaw.replace(/-/g, '')}`);
    } else {
      try {
        const { startUtc, endUtc } = resolveTimedUtcPair({
          start: ev.start,
          end: ev.end,
          startAt: ev.start_at ?? ev.startAt,
          endAt: ev.end_at ?? ev.endAt,
          timeZone: tz,
        });
        lines.push(`DTSTART:${startUtc}`);
        lines.push(`DTEND:${endUtc}`);
      } catch {}
    }
    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
