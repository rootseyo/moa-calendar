import { randomBytes, randomUUID } from 'node:crypto';
import { translateError, assigneeCopy } from './public/translations.js';
import {
  DEFAULT_TIMEZONE,
  normalizeTimeZone,
  todayInTimeZone,
  dayRangeUtc,
  formatOffsetLabel,
  projectEventToTimeZone,
} from './public/timezone.js';

// Customer share links ("고객용 공유 링크"): read-only, filtered views of one calendar for
// people outside Moa. What a link may show is decided here and only here:
//  - events of its calendar only, never cancelled ones,
//  - with filter_mode 'assignees', only events assigned to the chosen assignees,
//  - only inside the optional date range,
//  - title and time always; location and notes only with show_details,
//  - assignee names only for the chosen assignees, never emails or other members.

export const SHARE_LINK_LIMIT_PER_CALENDAR = 100;
export const LOGO_MAX_BYTES = 256 * 1024;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_EVENTS_PER_PAGE = 500;
const MAX_ICS_EVENTS = 2000;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;
const validDate = v => typeof v === 'string' && DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const addDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const monthOf = date => date.slice(0, 7);
const addMonths = (month, n) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return d.toISOString().slice(0, 7); };

export function todayIn(timeZone = DEFAULT_TIMEZONE, now = new Date()) {
  return todayInTimeZone(normalizeTimeZone(timeZone), now);
}

// ---------------------------------------------------------------------------
// Permissions

// Calendar owners and editors may manage links; for team-workspace calendars the editor must be a
// workspace admin or member (not a guest), and workspace admins may manage every calendar of the
// workspace even without calendar membership. Viewers and guests never can.
export function canManageShareLinks({ workspaceKind, calendarRole, workspaceRole }) {
  const calendarWriter = calendarRole === 'owner' || calendarRole === 'editor';
  if (workspaceKind === 'team') {
    if (workspaceRole === 'admin') return true;
    return calendarWriter && workspaceRole === 'member';
  }
  return calendarWriter;
}

export async function shareLinkAccess({ one, ident, userId }) {
  const row = await one(
    `SELECT c.id, c.name, c.workspace_id, w.kind AS workspace_kind, w.name AS workspace_name,
            w.timezone AS workspace_timezone, m.role AS calendar_role, wm.role AS workspace_role
     FROM calendars c
     JOIN workspaces w ON w.id = c.workspace_id
     LEFT JOIN members m ON m.calendar_id = c.id AND m.user_id = $2
     LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $2
     WHERE (c.id = $1 OR c.slug = $1) AND c.status = 'ACTIVE'`,
    ident, userId
  );
  if (!row || !canManageShareLinks({ workspaceKind: row.workspace_kind, calendarRole: row.calendar_role, workspaceRole: row.workspace_role })) {
    throw httpError(403, '고객용 공유 링크를 관리할 권한이 없습니다.');
  }
  return row;
}

// ---------------------------------------------------------------------------
// Management

const LINK_COLUMNS = `id, token, calendar_id, label, filter_mode, assignee_ids, show_details,
  to_char(range_start, 'YYYY-MM-DD') AS range_start, to_char(range_end, 'YYYY-MM-DD') AS range_end,
  expires_at, revoked_at, view_count, last_viewed_at, created_at, updated_at`;

export function linkStatus(link, now = Date.now()) {
  if (link.revoked_at) return 'revoked';
  if (link.expires_at && new Date(link.expires_at).getTime() <= now) return 'expired';
  return 'active';
}

export function presentLink(link, origin, now = Date.now()) {
  const base = origin.replace(/\/$/, '');
  const url = `${base}/s/${link.token}`;
  return {
    id: link.id,
    label: link.label,
    url,
    ics_url: `${url}/calendar.ics`,
    webcal_url: `${url}/calendar.ics`.replace(/^https?:/, 'webcal:'),
    filter_mode: link.filter_mode,
    assignee_ids: link.assignee_ids || [],
    show_details: Boolean(link.show_details),
    range_start: link.range_start || null,
    range_end: link.range_end || null,
    expires_at: link.expires_at ? new Date(link.expires_at).toISOString() : null,
    revoked_at: link.revoked_at ? new Date(link.revoked_at).toISOString() : null,
    status: linkStatus(link, now),
    view_count: Number(link.view_count || 0),
    last_viewed_at: link.last_viewed_at ? new Date(link.last_viewed_at).toISOString() : null,
    created_at: link.created_at ? new Date(link.created_at).toISOString() : null
  };
}

// Validates management input. `current` is the stored link for partial updates.
export function normalizeLinkInput(input, { memberIds, current = null, now = Date.now() }) {
  const b = input && typeof input === 'object' ? input : {};
  const has = key => Object.prototype.hasOwnProperty.call(b, key);
  const out = {};

  if (!current || has('label')) {
    const label = typeof b.label === 'string' ? b.label.trim() : '';
    if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) throw httpError(400, '링크 이름은 1~80자로 입력해 주세요.');
    out.label = label;
  }

  if (!current || has('filter_mode') || has('assignee_ids')) {
    const mode = has('filter_mode') ? b.filter_mode : (current?.filter_mode || 'all');
    if (!['all', 'assignees'].includes(mode)) throw httpError(400, '표시할 일정 범위를 확인해 주세요.');
    out.filter_mode = mode;
    if (mode === 'assignees') {
      const raw = has('assignee_ids') ? b.assignee_ids : current?.assignee_ids;
      if (!Array.isArray(raw) || raw.some(id => typeof id !== 'string')) throw httpError(400, '담당자를 한 명 이상 선택해 주세요.');
      const ids = [...new Set(raw)];
      if (ids.length < 1 || ids.length > 50) throw httpError(400, '담당자를 한 명 이상 선택해 주세요.');
      if (ids.some(id => !memberIds.has(id))) throw httpError(400, '담당자는 이 캘린더의 멤버여야 합니다.');
      out.assignee_ids = ids;
    } else {
      out.assignee_ids = [];
    }
  }

  if (!current || has('show_details')) out.show_details = b.show_details === true;

  if (!current || has('range_start') || has('range_end')) {
    const pick = key => {
      const value = has(key) ? b[key] : current?.[key];
      if (value === null || value === undefined || value === '') return null;
      if (!validDate(value)) throw httpError(400, '날짜 범위를 확인해 주세요.');
      return value;
    };
    const start = pick('range_start'), end = pick('range_end');
    if (start && end && end < start) throw httpError(400, '날짜 범위를 확인해 주세요.');
    out.range_start = start;
    out.range_end = end;
  }

  if (!current || has('expires_at')) {
    const value = b.expires_at;
    if (value === null || value === undefined || value === '') out.expires_at = null;
    else {
      const at = typeof value === 'string' ? Date.parse(value) : NaN;
      if (!Number.isFinite(at) || at <= now) throw httpError(400, '만료 일시는 현재 이후여야 합니다.');
      if (at > now + 5 * 366 * 86400_000) throw httpError(400, '만료 일시는 5년 이내로 정해 주세요.');
      out.expires_at = new Date(at).toISOString();
    }
  }
  return out;
}

async function calendarMemberIds(all, calendarId) {
  return new Set((await all('SELECT user_id FROM members WHERE calendar_id = $1', calendarId)).map(r => r.user_id));
}

export async function listShareLinks({ one, all, ident, userId, origin, now = Date.now() }) {
  const cal = await shareLinkAccess({ one, ident, userId });
  const links = await all(`SELECT ${LINK_COLUMNS} FROM calendar_share_links WHERE calendar_id = $1 ORDER BY (revoked_at IS NOT NULL), created_at DESC, id`, cal.id);
  const assignees = await all(
    `SELECT u.id, u.name FROM members m JOIN users u ON u.id = m.user_id
     WHERE m.calendar_id = $1 AND u.status = 'ACTIVE' ORDER BY u.name, u.id`,
    cal.id
  );
  return {
    calendar: { id: cal.id, name: cal.name },
    workspace: { kind: cal.workspace_kind, name: cal.workspace_kind === 'team' ? cal.workspace_name : null, timezone: cal.workspace_timezone || DEFAULT_TIMEZONE },
    assignees,
    links: links.map(link => presentLink(link, origin, now))
  };
}

export async function createShareLink({ one, all, transaction, ident, userId, input, origin, now = Date.now() }) {
  const cal = await shareLinkAccess({ one, ident, userId });
  const values = normalizeLinkInput(input, { memberIds: await calendarMemberIds(all, cal.id), now });
  const id = 'csl_' + randomUUID();
  const token = randomBytes(18).toString('base64url');
  const link = await transaction(async client => {
    await client.query('SELECT id FROM calendars WHERE id = $1 FOR UPDATE', [cal.id]);
    const count = (await client.query('SELECT count(*)::int AS n FROM calendar_share_links WHERE calendar_id = $1', [cal.id])).rows[0].n;
    if (count >= SHARE_LINK_LIMIT_PER_CALENDAR) throw httpError(400, '공유 링크는 캘린더마다 100개까지 만들 수 있어요.');
    return (await client.query(
      `INSERT INTO calendar_share_links(id, token, calendar_id, label, filter_mode, assignee_ids, show_details, range_start, range_end, expires_at, created_by)
       VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING ${LINK_COLUMNS}`,
      [id, token, cal.id, values.label, values.filter_mode, values.assignee_ids, values.show_details, values.range_start, values.range_end, values.expires_at, userId]
    )).rows[0];
  });
  return presentLink(link, origin, now);
}

async function lockLink(client, calendarId, linkId) {
  const link = (await client.query(`SELECT ${LINK_COLUMNS} FROM calendar_share_links WHERE id = $1 AND calendar_id = $2 FOR UPDATE`, [linkId, calendarId])).rows[0];
  if (!link) throw httpError(404, '공유 링크를 찾을 수 없습니다.');
  return link;
}

export async function updateShareLink({ one, all, transaction, ident, userId, linkId, input, origin, now = Date.now() }) {
  const cal = await shareLinkAccess({ one, ident, userId });
  const memberIds = await calendarMemberIds(all, cal.id);
  const link = await transaction(async client => {
    const current = await lockLink(client, cal.id, linkId);
    if (current.revoked_at) throw httpError(409, '중단된 링크는 수정할 수 없어요. 새 링크를 만들어 주세요.');
    const values = normalizeLinkInput(input, { memberIds, current, now });
    const merged = { ...current, ...values };
    return (await client.query(
      `UPDATE calendar_share_links SET label = $3, filter_mode = $4, assignee_ids = $5, show_details = $6,
         range_start = $7, range_end = $8, expires_at = $9, updated_at = now()
       WHERE id = $1 AND calendar_id = $2 RETURNING ${LINK_COLUMNS}`,
      [linkId, cal.id, merged.label, merged.filter_mode, merged.assignee_ids, merged.show_details, merged.range_start, merged.range_end, merged.expires_at]
    )).rows[0];
  });
  return presentLink(link, origin, now);
}

export async function revokeShareLink({ one, transaction, ident, userId, linkId, origin, now = Date.now() }) {
  const cal = await shareLinkAccess({ one, ident, userId });
  const link = await transaction(async client => {
    await lockLink(client, cal.id, linkId);
    return (await client.query(
      `UPDATE calendar_share_links SET revoked_at = COALESCE(revoked_at, now()), updated_at = now()
       WHERE id = $1 AND calendar_id = $2 RETURNING ${LINK_COLUMNS}`,
      [linkId, cal.id]
    )).rows[0];
  });
  return presentLink(link, origin, now);
}

export async function deleteShareLink({ one, run, ident, userId, linkId }) {
  const cal = await shareLinkAccess({ one, ident, userId });
  const result = await run('DELETE FROM calendar_share_links WHERE id = $1 AND calendar_id = $2', linkId, cal.id);
  if (!result.rowCount) throw httpError(404, '공유 링크를 찾을 수 없습니다.');
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Public side

const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

// Returns { link, status } or null when no customer link has this token.
export async function loadCustomerLink({ one, token, now = Date.now() }) {
  if (!TOKEN_RE.test(token || '')) return null;
  const link = await one(
    `SELECT l.id, l.token, l.calendar_id, l.label, l.filter_mode, l.assignee_ids, l.show_details,
            to_char(l.range_start, 'YYYY-MM-DD') AS range_start, to_char(l.range_end, 'YYYY-MM-DD') AS range_end,
            l.expires_at, l.revoked_at,
            w.id AS workspace_id, w.kind AS workspace_kind, w.name AS workspace_name, w.timezone AS workspace_timezone,
            w.logo_url, w.logo_type, (w.logo_data IS NOT NULL) AS has_logo_data, w.logo_updated_at
     FROM calendar_share_links l
     JOIN calendars c ON c.id = l.calendar_id AND c.status = 'ACTIVE'
     JOIN workspaces w ON w.id = c.workspace_id
     WHERE l.token = $1`,
    token
  );
  if (!link) return null;
  return { link, status: linkStatus(link, now) };
}

export function recordLinkView({ run, linkId }) {
  return run('UPDATE calendar_share_links SET view_count = view_count + 1, last_viewed_at = now() WHERE id = $1', linkId);
}

// The month a page shows, clamped to the link's date range, plus the event window inside it.
export function monthWindow(link, requested, today) {
  const minMonth = link.range_start ? monthOf(link.range_start) : null;
  const maxMonth = link.range_end ? monthOf(link.range_end) : null;
  let month = MONTH_RE.test(requested || '') && Number(requested.slice(5)) >= 1 && Number(requested.slice(5)) <= 12 ? requested : monthOf(today);
  if (minMonth && month < minMonth) month = minMonth;
  if (maxMonth && month > maxMonth) month = maxMonth;
  let from = `${month}-01`;
  let toExclusive = `${addMonths(month, 1)}-01`;
  if (link.range_start && link.range_start > from) from = link.range_start;
  if (link.range_end && addDays(link.range_end, 1) < toExclusive) toExclusive = addDays(link.range_end, 1);
  const prev = addMonths(month, -1), next = addMonths(month, 1);
  return {
    month,
    from,
    toExclusive,
    prev: !minMonth || prev >= minMonth ? prev : null,
    next: !maxMonth || next <= maxMonth ? next : null
  };
}

// The single query that decides which events a link exposes. Columns outside the visible
// fields are never selected, so nothing else can reach the page or the feed.
export async function loadLinkEvents({ all, link, from, toExclusive, limit = MAX_EVENTS_PER_PAGE, timeZone }) {
  const tz = normalizeTimeZone(timeZone || link.workspace_timezone, DEFAULT_TIMEZONE);
  const columns = [
    'e.id', 'e.title', 'e.start', 'e."end"',
    'e.start_at', 'e.end_at',
    "to_char(e.start_date, 'YYYY-MM-DD') AS start_date",
    "to_char(e.end_date, 'YYYY-MM-DD') AS end_date",
    'e.all_day', 'e.color', 'e.assignee_id'
  ];
  if (link.show_details) columns.push('e.location', 'e.notes');
  const params = [link.calendar_id];
  const where = ['e.calendar_id = $1', 'e.is_cancelled IS NOT TRUE'];
  if (link.filter_mode === 'assignees') {
    params.push(link.assignee_ids || []);
    where.push(`e.assignee_id = ANY($${params.length}::text[])`);
  } else if (link.filter_mode !== 'all') {
    return [];
  }
  const lower = [from, link.range_start].filter(Boolean).sort().pop();
  const upperCandidates = [toExclusive, link.range_end ? addDays(link.range_end, 1) : null].filter(Boolean).sort();
  const upper = upperCandidates[0];
  const bounds = dayRangeUtc(lower, upper, tz);
  if (lower) {
    params.push(lower);
    const pDate = params.length;
    params.push(bounds.startIso);
    const pUtc = params.length;
    where.push(`((e.all_day AND e.end_date > $${pDate}::date) OR (NOT e.all_day AND e.end_at > $${pUtc}::timestamptz))`);
  }
  if (upper) {
    params.push(upper);
    const pDate = params.length;
    params.push(bounds.endIso);
    const pUtc = params.length;
    where.push(`((e.all_day AND e.start_date < $${pDate}::date) OR (NOT e.all_day AND e.start_at < $${pUtc}::timestamptz))`);
  }
  params.push(tz);
  const pTz = params.length;
  params.push(Math.max(1, Math.min(Number(limit) || MAX_EVENTS_PER_PAGE, MAX_ICS_EVENTS)));
  const rows = await all(
    `SELECT ${columns.join(', ')} FROM events e WHERE ${where.join(' AND ')}
     ORDER BY COALESCE(e.start_date, (e.start_at AT TIME ZONE $${pTz})::date), e.sort_order ASC NULLS LAST, COALESCE(e.start_at, (e.start_date::timestamp AT TIME ZONE $${pTz})), e.title, e.id
     LIMIT $${params.length}`,
    ...params
  );
  // Belt and braces: drop anything the filters would not allow, and strip the assignee id.
  const allowed = link.filter_mode === 'assignees' ? new Set(link.assignee_ids || []) : null;
  return rows.filter(ev => !allowed || allowed.has(ev.assignee_id)).map(ev => {
    const projected = projectEventToTimeZone(ev, tz);
    const out = {
      id: projected.id,
      title: projected.title,
      start: projected.start,
      end: projected.end,
      start_at: projected.start_at,
      end_at: projected.end_at,
      start_date: projected.start_date,
      end_date: projected.end_date,
      all_day: Boolean(projected.all_day),
      color: projected.color,
    };
    if (allowed) out.assignee_id = ev.assignee_id;
    if (link.show_details) { out.location = ev.location || ''; out.notes = ev.notes || ''; }
    return out;
  });
}

export async function loadIcsEvents({ all, link, today, timeZone }) {
  const tz = normalizeTimeZone(timeZone || link.workspace_timezone, DEFAULT_TIMEZONE);
  const effectiveToday = today || todayIn(tz);
  const from = link.range_start ? null : addDays(effectiveToday, -365);
  return loadLinkEvents({ all, link, from, toExclusive: null, limit: MAX_ICS_EVENTS, timeZone: tz });
}

// Names of the chosen assignees who are still calendar members. Never emails.
export async function loadAssigneeNames({ all, link }) {
  if (link.filter_mode !== 'assignees' || !link.assignee_ids?.length) return new Map();
  const rows = await all(
    `SELECT u.id, u.name FROM members m JOIN users u ON u.id = m.user_id
     WHERE m.calendar_id = $1 AND m.user_id = ANY($2::text[])`,
    link.calendar_id, link.assignee_ids
  );
  return new Map(rows.map(r => [r.id, r.name]));
}

export function pickLanguage({ query, cookie = '', acceptLanguage = '' }) {
  if (['en', 'ko', 'ja'].includes(query)) return query;
  const saved = cookie.match(/(?:^|;\s*)moa_language=(en|ja|ko)(?:;|$)/)?.[1];
  if (saved) return saved;
  for (const part of String(acceptLanguage).split(',')) {
    const code = part.trim().slice(0, 2).toLowerCase();
    if (['en', 'ko', 'ja'].includes(code)) return code;
  }
  return 'en';
}

const t = (lang, key, vars = {}) => {
  let text = lang === 'ko' ? key : translateError(key, lang);
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
};
const LOCALES = { en: 'en-US', ko: 'ko-KR', ja: 'ja-JP' };
const utcDate = date => new Date(`${date}T00:00:00Z`);
const fmt = (lang, options) => new Intl.DateTimeFormat(LOCALES[lang] || 'en-US', { timeZone: 'UTC', ...options });

function formatTime(lang, ev, dateKey) {
  if (ev.all_day) return t(lang, '하루 종일');
  const startDate = ev.start.slice(0, 10), endDate = ev.end.slice(0, 10);
  const startText = startDate === dateKey ? ev.start.slice(11, 16) : `${fmt(lang, { month: 'numeric', day: 'numeric' }).format(utcDate(startDate))} ${ev.start.slice(11, 16)}`;
  const endText = endDate === startDate ? ev.end.slice(11, 16) : `${fmt(lang, { month: 'numeric', day: 'numeric' }).format(utcDate(endDate))} ${ev.end.slice(11, 16)}`;
  return `${startText} – ${endText}`;
}

const COLOR_KEYS = new Set(['sage', 'blue', 'peach', 'lavender', 'coral', 'rose', 'yellow', 'teal', 'orange', 'cyan', 'indigo', 'slate']);

// The live-updating part of the page (also served alone to the page script).
export function renderEventsSection({ link, events, assigneeNames = new Map(), window, lang, timeZone }) {
  const tz = normalizeTimeZone(timeZone || link?.workspace_timezone, DEFAULT_TIMEZONE);
  const groups = new Map();
  for (const rawEv of events) {
    const ev = (rawEv.start_at || rawEv.start_date) ? projectEventToTimeZone(rawEv, tz) : rawEv;
    let key = ev.start.slice(0, 10);
    if (key < window.from) key = window.from;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ev);
  }
  const showAssignee = link.filter_mode === 'assignees' && (link.assignee_ids || []).length > 1;
  const dayFormat = fmt(lang, { month: 'long', day: 'numeric', weekday: 'short' });
  const body = events.length === 0
    ? `<div class="cs-empty"><p>${esc(t(lang, '이 기간에는 공유된 일정이 없습니다.'))}</p></div>`
    : [...groups.keys()].sort().map(key => `
      <section class="cs-day" data-date="${esc(key)}">
        <h2 class="cs-day-title"><span>${esc(dayFormat.format(utcDate(key)))}</span><small class="cs-today-tag" hidden>${esc(t(lang, '오늘'))}</small></h2>
        ${groups.get(key).map(ev => {
          const name = showAssignee && ev.assignee_id ? assigneeNames.get(ev.assignee_id) : null;
          const color = COLOR_KEYS.has(ev.color) ? ev.color : 'sage';
          return `<article class="cs-event cs-${color}">
            <div class="cs-time">${esc(formatTime(lang, ev, key))}</div>
            <div class="cs-title">${esc(ev.title)}</div>
            ${name ? `<div class="cs-meta">${esc((assigneeCopy[lang] || assigneeCopy.en).assignee)}: ${esc(name)}</div>` : ''}
            ${link.show_details && ev.location ? `<div class="cs-meta">📍 ${esc(ev.location)}</div>` : ''}
            ${link.show_details && ev.notes ? `<div class="cs-notes">${esc(ev.notes)}</div>` : ''}
          </article>`;
        }).join('')}
      </section>`).join('');
  return `<div id="cs-events" data-month="${esc(window.month)}" data-count="${events.length}">${body}</div>`;
}

const DARK_TOKENS = `--bg:#121916;--surface:#1b2420;--text:#e6efe9;--muted:#9aaea2;--border:#2b3a33;--accent:#63b384;--on-accent:#0f1a14;--chip:#22302a;
--sage-bg:#1e3628;--sage:#7fd19c;--blue-bg:#1b2c44;--blue:#8cb4ff;--peach-bg:#3a271b;--peach:#ffb27a;--lavender-bg:#2f2140;--lavender:#d1a8ff;--coral-bg:#3c1f22;--coral:#ff9c9c;--rose-bg:#3b1f30;--rose:#ff9fcf;--yellow-bg:#383118;--yellow:#f5d76e;--teal-bg:#183634;--teal:#6fe3d3;--orange-bg:#3c2618;--orange:#ffb27a;--cyan-bg:#173242;--cyan:#7fd6ff;--indigo-bg:#222645;--indigo:#a9b6ff;--slate-bg:#252f38;--slate:#b8c4cf;color-scheme:dark`;

const PAGE_STYLE = `
:root{--bg:#f6f8f5;--surface:#fff;--text:#1f2f27;--muted:#64736a;--border:#e1e8df;--accent:#38664e;--on-accent:#fff;--chip:#eef3ec;
--sage-bg:#eaf4ec;--sage:#2f6b45;--blue-bg:#ebf3fe;--blue:#2563eb;--peach-bg:#fff2e5;--peach:#ea580c;--lavender-bg:#f6eefd;--lavender:#9333ea;--coral-bg:#feeeee;--coral:#dc2626;--rose-bg:#fdf2f8;--rose:#db2777;--yellow-bg:#fefce8;--yellow:#ca8a04;--teal-bg:#e6fffa;--teal:#0d9488;--orange-bg:#fff7ed;--orange:#ea580c;--cyan-bg:#f0f9ff;--cyan:#0284c7;--indigo-bg:#eef2ff;--indigo:#4f46e5;--slate-bg:#f8fafc;--slate:#64748b;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK_TOKENS}}}
:root[data-theme="dark"]{${DARK_TOKENS}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:Inter,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Hiragino Sans","Malgun Gothic",sans-serif;line-height:1.5;-webkit-text-size-adjust:100%}
.cs-wrap{max-width:640px;margin:0 auto;padding:20px 16px 48px}
.cs-head{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:18px 16px}
.cs-brand{display:flex;align-items:center;gap:10px;min-width:0}
.cs-brand img{width:40px;height:40px;object-fit:contain;border-radius:8px;background:var(--surface);flex:0 0 auto}
.cs-brand-mark{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:9px;background:var(--accent);color:var(--on-accent);font:italic 22px/1 Georgia,serif;padding-bottom:3px;flex:0 0 auto}
.cs-brand-name{font-weight:700;font-size:15px;overflow-wrap:anywhere}
.cs-head h1{font-size:22px;letter-spacing:-.4px;margin:14px 0 4px;overflow-wrap:anywhere}
.cs-sub{margin:0;color:var(--muted);font-size:13px;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center}
.cs-live{display:inline-flex;align-items:center;gap:6px}
.cs-live::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--muted)}
.cs-live[data-state="live"]::before{background:#22c55e}
.cs-nav{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:18px 0 6px}
.cs-nav h2{font-size:18px;margin:0;text-align:center;flex:1}
.cs-nav a,.cs-nav span.cs-nav-off{display:inline-flex;align-items:center;justify-content:center;min-width:44px;min-height:44px;border-radius:12px;border:1px solid var(--border);background:var(--surface);color:var(--text);text-decoration:none;font-size:18px}
.cs-nav span.cs-nav-off{opacity:.35}
.cs-day{margin-top:16px}
.cs-day-title{display:flex;align-items:center;gap:8px;font-size:14px;margin:0 2px 8px;color:var(--muted)}
.cs-day.is-today .cs-day-title{color:var(--accent)}
.cs-today-tag{font-size:11px;font-weight:700;background:var(--accent);color:var(--on-accent);border-radius:999px;padding:1px 8px}
.cs-event{background:var(--sage-bg);border-left:4px solid var(--sage);border-radius:12px;padding:12px 14px;margin-bottom:8px}
${[...COLOR_KEYS].map(c => `.cs-${c}{background:var(--${c}-bg);border-left-color:var(--${c})}`).join('')}
.cs-time{font-size:12px;font-weight:600;color:var(--muted)}
.cs-title{font-size:15px;font-weight:650;margin-top:2px;overflow-wrap:anywhere}
.cs-meta{font-size:13px;color:var(--muted);margin-top:4px;overflow-wrap:anywhere}
.cs-notes{font-size:13px;margin-top:6px;white-space:pre-line;overflow-wrap:anywhere}
.cs-empty{background:var(--surface);border:1px dashed var(--border);border-radius:14px;padding:32px 16px;text-align:center;color:var(--muted);margin-top:16px}
.cs-subscribe{margin-top:24px;background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:16px}
.cs-subscribe h2{font-size:15px;margin:0 0 4px}
.cs-subscribe p{font-size:13px;color:var(--muted);margin:0 0 12px}
.cs-actions{display:flex;flex-wrap:wrap;gap:8px}
.cs-btn{flex:1 1 180px;display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:10px 14px;border-radius:12px;font-weight:600;font-size:14px;text-decoration:none;border:1px solid var(--border);color:var(--text);background:var(--surface)}
.cs-btn.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.cs-cta{margin-top:24px;border:1px solid var(--border);background:var(--chip);border-radius:16px;padding:18px 16px;text-align:center}
.cs-cta h2{font-size:16px;margin:0 0 6px}
.cs-cta p{font-size:13px;color:var(--muted);margin:0 0 12px}
.cs-foot{margin-top:24px;text-align:center;font-size:12px;color:var(--muted)}
.cs-foot a{color:var(--accent);font-weight:600;text-decoration:none}
.cs-gone{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px}
.cs-gone .cs-head{max-width:420px;text-align:center}
`;

function brandBlock({ link, lang, logoSrc }) {
  if (link.workspace_kind === 'team') {
    return `<div class="cs-brand">${logoSrc ? `<img src="${esc(logoSrc)}" alt="" width="40" height="40" referrerpolicy="no-referrer">` : ''}<span class="cs-brand-name">${esc(link.workspace_name)}</span></div>`;
  }
  return `<div class="cs-brand"><span class="cs-brand-mark" aria-hidden="true">m</span><span class="cs-brand-name">${esc(t(lang, '모아 캘린더'))}</span></div>`;
}

// Logo source for a link's workspace: uploaded image through the link-scoped route, or the
// stored https URL. Personal workspaces never show a custom logo.
export function logoSource(link) {
  if (link.workspace_kind !== 'team') return null;
  if (link.has_logo_data) return `/s/${encodeURIComponent(link.token)}/logo?v=${link.logo_updated_at ? new Date(link.logo_updated_at).getTime() : 0}`;
  if (link.logo_url) return link.logo_url;
  return null;
}

export function shareLinkCsp(link) {
  let imgSrc = "'self' data:";
  const src = link ? logoSource(link) : null;
  if (src && /^https:/.test(src)) { try { imgSrc += ' ' + new URL(src).origin; } catch {} }
  return `default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src ${imgSrc}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
}

function moaFooter({ lang, origin, team }) {
  const base = origin.replace(/\/$/, '');
  if (team) {
    return `<footer class="cs-foot"><p>${esc(t(lang, '읽기 전용 일정'))} · <a href="${esc(base)}/?ref=customer_share" target="_blank" rel="noopener">Powered by ${esc(t(lang, '모아 캘린더'))}</a></p></footer>`;
  }
  return `<section class="cs-cta">
      <h2>${esc(t(lang, '나도 10초 만에 내 일정 링크 만들기'))}</h2>
      <p>${esc(t(lang, '가족, 연인, 친구와 링크 하나로 실시간 일정을 함께 관리하고 원하는 기간만 깔끔하게 공유해 보세요.'))}</p>
      <div class="cs-actions"><a class="cs-btn primary" href="${esc(base)}/?try=1&amp;ref=customer_share">${esc(t(lang, '로그인 없이 먼저 체험하기 →'))}</a></div>
    </section>
    <footer class="cs-foot"><p>${esc(t(lang, '실시간으로 함께 쓰는 가벼운 캘린더,'))} <a href="${esc(base)}/?ref=customer_share" target="_blank" rel="noopener">${esc(t(lang, '모아 캘린더'))} ↗</a></p></footer>`;
}

export function renderCustomerSharePage({ link, events, assigneeNames, window, lang = 'en', origin = '', langParam = '', explicitMonth = false, timeZone, today }) {
  const tz = normalizeTimeZone(timeZone || link?.workspace_timezone, DEFAULT_TIMEZONE);
  const effectiveToday = today || todayIn(tz);
  const base = origin.replace(/\/$/, '');
  const pageUrl = `${base}/s/${encodeURIComponent(link.token)}`;
  const icsPath = `/s/${encodeURIComponent(link.token)}/calendar.ics`;
  const webcal = `${base}${icsPath}`.replace(/^https?:/, 'webcal:');
  const monthTitle = fmt(lang, { year: 'numeric', month: 'long' }).format(utcDate(`${window.month}-01`));
  const q = m => `?m=${m}${langParam ? `&amp;lang=${esc(langParam)}` : ''}`;
  const team = link.workspace_kind === 'team';
  const siteName = team ? link.workspace_name : t(lang, '모아 캘린더');
  const expiry = link.expires_at
    ? t(lang, '{date}까지 공유', { date: fmt(lang, { year: 'numeric', month: 'short', day: 'numeric', timeZone: tz }).format(new Date(link.expires_at)) })
    : '';
  const tzBadge = `${tz.replace(/_/g, ' ')} (${formatOffsetLabel(tz)})`;
  return `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${esc(link.label)} · ${esc(siteName)}</title>
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(link.label)} · ${esc(siteName)}">
<meta property="og:description" content="${esc(t(lang, '읽기 전용 일정'))}">
<meta property="og:url" content="${esc(pageUrl)}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>${PAGE_STYLE}</style>
</head>
<body>
<div class="cs-wrap" id="cs-root" data-token="${esc(link.token)}" data-month="${esc(window.month)}" data-explicit-month="${explicitMonth ? '1' : ''}" data-timezone="${esc(tz)}" data-today="${esc(effectiveToday)}">
  <header class="cs-head">
    ${brandBlock({ link, lang, logoSrc: logoSource(link) })}
    <h1>${esc(link.label)}</h1>
    <p class="cs-sub"><span>${esc(t(lang, '읽기 전용 일정'))}</span><span class="cs-live" id="cs-live" data-state="idle">${esc(t(lang, '실시간 업데이트'))}</span><span class="cs-tz">${esc(tzBadge)}</span>${expiry ? `<span>${esc(expiry)}</span>` : ''}</p>
  </header>
  <nav class="cs-nav" aria-label="${esc(t(lang, '월 이동'))}">
    ${window.prev ? `<a href="${q(window.prev)}" aria-label="${esc(t(lang, '이전 달'))}">‹</a>` : '<span class="cs-nav-off" aria-hidden="true">‹</span>'}
    <h2>${esc(monthTitle)}</h2>
    ${window.next ? `<a href="${q(window.next)}" aria-label="${esc(t(lang, '다음 달'))}">›</a>` : '<span class="cs-nav-off" aria-hidden="true">›</span>'}
  </nav>
  <main>${renderEventsSection({ link, events, assigneeNames, window, lang, timeZone: tz })}</main>
  <section class="cs-subscribe">
    <h2>${esc(t(lang, '내 캘린더 앱에서 구독'))}</h2>
    <p>${esc(t(lang, '일정이 바뀌면 캘린더 앱에도 자동으로 반영돼요.'))}</p>
    <div class="cs-actions">
      <a class="cs-btn primary" href="${esc(webcal)}">${esc(t(lang, '캘린더 구독하기'))}</a>
      <a class="cs-btn" href="${esc(icsPath)}" download="schedule.ics">${esc(t(lang, '.ics 파일 받기'))}</a>
    </div>
  </section>
  ${moaFooter({ lang, origin, team })}
</div>
<script src="/customer-share.js?v=20261208-tz-v1" defer></script>
</body>
</html>`;
}

export function renderCustomerShareGone({ status, lang = 'en', origin = '' }) {
  const heading = status === 'revoked' ? '공유가 중단된 일정입니다' : status === 'expired' ? '공유 기간이 만료되었습니다' : '일정을 찾을 수 없습니다';
  const body = status === 'missing' ? '링크 주소를 다시 확인해 주세요.' : '새로운 링크가 필요하시면 공유자에게 요청해 주세요.';
  return `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>${esc(t(lang, heading))}</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>${PAGE_STYLE}</style>
</head>
<body><div class="cs-gone"><div class="cs-head"><h1>${esc(t(lang, heading))}</h1><p class="cs-sub" style="justify-content:center">${esc(t(lang, body))}</p>
<p class="cs-foot"><a href="${esc(origin.replace(/\/$/, '') || '/')}/">${esc(t(lang, '모아 캘린더'))}</a></p></div></div></body>
</html>`;
}

// ---------------------------------------------------------------------------
// Live updates: SSE streams per link, woken when the calendar changes.

export function createShareStreamHub({ perLink = 25, total = 2000 } = {}) {
  const streams = new Map();
  return {
    get size() { return streams.size; },
    add({ linkId, calendarId, res }) {
      if (streams.size >= total) return null;
      let count = 0;
      for (const s of streams.values()) if (s.linkId === linkId) count++;
      if (count >= perLink) return null;
      const id = randomUUID();
      streams.set(id, { id, linkId, calendarId, res });
      return id;
    },
    remove(id) { streams.delete(id); },
    notify(calendarId) {
      for (const s of streams.values()) if (s.calendarId === calendarId) {
        try { s.res.write('event: change\ndata: {}\n\n'); } catch {}
      }
    },
    closeLink(linkId) {
      for (const [id, s] of streams) if (s.linkId === linkId) {
        streams.delete(id);
        try { s.res.write('event: gone\ndata: {}\n\n'); s.res.end(); } catch {}
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Workspace logo

const sniffImage = buf => {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (buf.length >= 6 && ['GIF87a', 'GIF89a'].includes(buf.subarray(0, 6).toString('latin1'))) return 'image/gif';
  return null;
};

// Accepts a data: URL. The declared type must be an allowed raster type and match the bytes.
export function parseLogoDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') throw httpError(400, '로고 이미지를 선택해 주세요.');
  const match = dataUrl.match(/^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) throw httpError(400, '로고는 PNG, JPEG, WebP 또는 GIF 이미지만 올릴 수 있어요.');
  const declared = match[1].toLowerCase();
  if (!LOGO_TYPES.includes(declared)) throw httpError(400, '로고는 PNG, JPEG, WebP 또는 GIF 이미지만 올릴 수 있어요.');
  const data = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!data.length) throw httpError(400, '로고 이미지를 선택해 주세요.');
  if (data.length > LOGO_MAX_BYTES) throw httpError(413, '로고 이미지는 256KB 이하로 올려 주세요.');
  const actual = sniffImage(data);
  if (!actual || actual !== declared) throw httpError(400, '로고는 PNG, JPEG, WebP 또는 GIF 이미지만 올릴 수 있어요.');
  return { type: actual, data };
}

export function validateLogoUrl(value) {
  if (typeof value !== 'string' || value.length > 500) throw httpError(400, '로고 주소는 https://로 시작하는 500자 이하 주소여야 해요.');
  let url;
  try { url = new URL(value.trim()); } catch { throw httpError(400, '로고 주소는 https://로 시작하는 500자 이하 주소여야 해요.'); }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) {
    throw httpError(400, '로고 주소는 https://로 시작하는 500자 이하 주소여야 해요.');
  }
  return url.href;
}

async function lockWorkspaceAdmin(client, workspaceId, actorId) {
  const ws = (await client.query('SELECT id, kind FROM workspaces WHERE id = $1 FOR UPDATE', [workspaceId])).rows[0];
  const role = ws ? (await client.query('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [workspaceId, actorId])).rows[0]?.role : null;
  if (!ws || !role) throw httpError(403, '이 워크스페이스에 접근할 권한이 없습니다.');
  if (role !== 'admin') throw httpError(403, '워크스페이스 관리자만 사용할 수 있는 기능입니다.');
  if (ws.kind !== 'team') throw httpError(400, '로고는 팀 워크스페이스에만 설정할 수 있어요.');
  return ws;
}

export async function setWorkspaceLogo({ transaction, actorId, workspaceId, input }) {
  const b = input && typeof input === 'object' ? input : {};
  const upload = b.data_url !== undefined ? parseLogoDataUrl(b.data_url) : null;
  const url = upload ? null : validateLogoUrl(b.url);
  return transaction(async client => {
    await lockWorkspaceAdmin(client, workspaceId, actorId);
    await client.query(
      'UPDATE workspaces SET logo_data = $2, logo_type = $3, logo_url = $4, logo_updated_at = now(), updated_at = now() WHERE id = $1',
      [workspaceId, upload?.data || null, upload?.type || null, url]
    );
    return { ok: true, logo: upload ? { kind: 'upload' } : { kind: 'url', url } };
  });
}

export async function clearWorkspaceLogo({ transaction, actorId, workspaceId }) {
  return transaction(async client => {
    await lockWorkspaceAdmin(client, workspaceId, actorId);
    await client.query('UPDATE workspaces SET logo_data = NULL, logo_type = NULL, logo_url = NULL, logo_updated_at = now(), updated_at = now() WHERE id = $1', [workspaceId]);
    return { ok: true };
  });
}

export async function workspaceLogoInfo({ one, workspaceId }) {
  const row = await one('SELECT logo_url, (logo_data IS NOT NULL) AS has_data, logo_updated_at FROM workspaces WHERE id = $1', workspaceId);
  if (!row) return null;
  if (row.has_data) return { kind: 'upload', version: row.logo_updated_at ? new Date(row.logo_updated_at).getTime() : 0 };
  if (row.logo_url) return { kind: 'url', url: row.logo_url };
  return null;
}
