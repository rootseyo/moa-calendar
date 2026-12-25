import { EVENT_COLORS } from './public/event-utils.js';
import { addDaysToDateString, isValidDateString, parseToUtcDate, resolveTimeZone, todayInTimeZone } from './public/timezone.js';

// Every tool goes through the app's own HTTP API as the token's owner, so roles, read-only calendars,
// iCloud sync, notifications and activity history behave exactly as they do in the app.
const DEFAULT_LIMIT = 100, MAX_LIMIT = 200, DEFAULT_RANGE_DAYS = 30;
const problem = message => { throw Object.assign(new Error(message), { status: 400 }); };

const text = (description, extra = {}) => ({ type: 'string', description, ...extra });
const flag = description => ({ type: 'boolean', description });
const WHEN = 'All-day events: YYYY-MM-DD. Timed events: YYYY-MM-DDTHH:MM in the calendar time zone (see list_calendars).';
const eventFields = {
 title: text('Event title', { minLength: 1, maxLength: 100 }),
 start: text(`Start. ${WHEN}`),
 end: text(`End. ${WHEN} For all-day events this is the last day, inclusive.`),
 all_day: flag('Whether the event lasts whole days'),
 location: text('Place', { maxLength: 200 }),
 notes: text('Notes', { maxLength: 2000 }),
 category: text('Category label', { maxLength: 50 }),
 color: text('Color', { enum: EVENT_COLORS }),
 is_todo: flag('Show the event as a to-do with a checkbox'),
 reminder_minutes: { type: 'integer', enum: [10, 30, ...Array.from({ length: 23 }, (_, i) => (i + 1) * 60), 1440], description: 'Turn on a reminder this many minutes before the start' },
};
const scope = text('For a repeating event: only this one, or this and all later ones. Default: this.', { enum: ['this', 'this_and_future'] });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const tools = [
 {
  name: 'list_calendars', title: 'List calendars', write: false,
  description: 'List the calendars this person can open, with id, role, whether events can be changed, and time zone. Calendars imported from Google are not available here.',
  inputSchema: object({}),
  annotations: { readOnlyHint: true, openWorldHint: false },
 },
 {
  name: 'list_events', title: 'List or search events', write: false,
  description: `List events that overlap a date range, sorted by start. Defaults to today and the next ${DEFAULT_RANGE_DAYS} days across every calendar. Events copied from Google are left out and counted in google_events_hidden.`,
  inputSchema: object({
   calendar_id: text('Only this calendar'),
   from: text('First day, YYYY-MM-DD'),
   to: text('Last day, inclusive, YYYY-MM-DD'),
   query: text('Only events whose title, notes, location or category contain this text', { maxLength: 100 }),
   limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `Maximum events to return (default ${DEFAULT_LIMIT})` },
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
 },
 {
  name: 'create_event', title: 'Create an event', write: true,
  description: 'Add an event to a calendar. Other members of a shared calendar see it and may be notified.',
  inputSchema: object({
   calendar_id: text('Calendar id from list_calendars'),
   ...eventFields,
   repeat: object({
    frequency: text('How often it repeats', { enum: ['weekdays', 'weekly', 'biweekly', 'monthly', 'yearly'] }),
    count: { type: 'integer', minimum: 2, description: 'Total number of events to create (weekly and biweekly up to 52, weekdays up to 60)' },
   }, ['frequency', 'count']),
  }, ['calendar_id', 'title', 'start', 'end']),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
 },
 {
  name: 'update_event', title: 'Change an event', write: true,
  description: 'Change only the given fields of an event. Moving start without end keeps the duration.',
  inputSchema: object({
   calendar_id: text('Calendar id of the event'), event_id: text('Event id from list_events'), ...eventFields,
   completed: flag('Mark a to-do as done or not done'),
   is_cancelled: flag('Mark the event as cancelled without deleting it'),
   apply_to: { ...scope, description: `${scope.description} Date and time changes always affect only this one.` },
  }, ['calendar_id', 'event_id']),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
 },
 {
  name: 'delete_event', title: 'Delete an event', write: true,
  description: 'Permanently delete an event for everyone on the calendar. This cannot be undone; confirm with the person first.',
  inputSchema: object({ calendar_id: text('Calendar id of the event'), event_id: text('Event id from list_events'), apply_to: scope }, ['calendar_id', 'event_id']),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
 },
];

export const listTools = canWrite => tools.filter(tool => canWrite || !tool.write).map(({ write, ...tool }) => tool);
export const findTool = (name, canWrite) => tools.find(tool => tool.name === name && (canWrite || !tool.write));

function checkArguments(schema, args, path = '') {
 for (const key of schema.required) if (args[key] === undefined) problem(`Missing argument: ${path}${key}`);
 for (const [key, value] of Object.entries(args)) {
  const rule = Object.hasOwn(schema.properties, key) ? schema.properties[key] : null;
  const label = path + key;
  if (!rule) problem(`Unknown argument: ${label}`);
  const type = rule.type === 'integer' ? Number.isInteger(value) : rule.type === 'object' ? Boolean(value) && typeof value === 'object' && !Array.isArray(value) : typeof value === rule.type;
  if (!type) problem(`${label} must be ${rule.type === 'integer' ? 'an integer' : `a ${rule.type}`}`);
  if (rule.enum && !rule.enum.includes(value)) problem(`${label} must be one of: ${rule.enum.join(', ')}`);
  if (rule.minLength && !value.trim()) problem(`${label} must not be empty`);
  if (rule.maxLength && value.length > rule.maxLength) problem(`${label} must be at most ${rule.maxLength} characters`);
  if (value < rule.minimum || value > rule.maximum) problem(`${label} is out of range`);
  if (rule.type === 'object') checkArguments(rule, value, `${label}.`);
 }
}

const dateArgument = (value, name) => isValidDateString(value) ? value : problem(`${name} must be a date like 2026-12-31`);

function describeEvent(event, calendar) {
 const result = {
  id: event.id, calendar_id: calendar.id, calendar: calendar.name, title: event.title, all_day: event.all_day,
  start: event.all_day ? event.start_date : event.start,
  // Stored all-day ends are exclusive; people and models expect the last day.
  end: event.all_day ? addDaysToDateString(event.end_date, -1) : event.end,
 };
 for (const key of ['location', 'notes', 'category']) if (event[key]) result[key] = event[key];
 if (event.is_todo) { result.is_todo = true; result.completed = event.completed; }
 if (event.is_cancelled) result.is_cancelled = true;
 if (event.reminder_enabled) result.reminder_minutes = event.reminder_minutes;
 if (event.series_id) result.repeats = true;
 return result;
}

// api(method, path, data) calls the app's API; all(sql, ...params) reads the database.
export async function callTool({ name, args, canWrite, user, api, all }) {
 const tool = findTool(name, canWrite);
 checkArguments(tool.inputSchema, args);

 const calendars = (await api('GET', '/api/calendars')).filter(calendar => calendar.source_provider !== 'google').map(calendar => ({
  id: calendar.id, name: calendar.name, role: calendar.role, can_edit: !calendar.read_only,
  timezone: resolveTimeZone({ userTimeZone: user.timezone, workspaceTimeZone: calendar.workspace_timezone }),
 }));
 if (name === 'list_calendars') return { calendars };

 const calendarFor = id => calendars.find(calendar => calendar.id === id) || problem('No such calendar. Use an id from list_calendars.');
 const load = async calendar => {
  const [events, copied] = await Promise.all([
   api('GET', `/api/calendars/${encodeURIComponent(calendar.id)}/events`),
   all('SELECT local_event_id FROM calendar_migration_copies WHERE target_calendar_id = $1', calendar.id),
  ]);
  const google = new Set(copied.map(row => row.local_event_id));
  return { events: events.filter(event => !google.has(event.id)), google: events.filter(event => google.has(event.id)) };
 };

 if (name === 'list_events') {
  const targets = args.calendar_id === undefined ? calendars : [calendarFor(args.calendar_id)];
  const from = args.from === undefined ? null : dateArgument(args.from, 'from');
  const to = args.to === undefined ? null : dateArgument(args.to, 'to');
  const today = todayInTimeZone(targets[0]?.timezone);
  const first = from || (to && to < today ? to : today), last = to || addDaysToDateString(first, DEFAULT_RANGE_DAYS);
  if (last < first) problem('to must not be before from');
  const overlaps = event => event.start.slice(0, 10) <= last && (event.end > `${first}T00:00` || event.start >= `${first}T00:00`);
  const needle = (args.query || '').trim().toLowerCase();
  const matches = event => overlaps(event) && (!needle || [event.title, event.notes, event.location, event.category].some(value => value?.toLowerCase().includes(needle)));
  const found = [];
  let hidden = 0;
  for (const calendar of targets) {
   const { events, google } = await load(calendar);
   found.push(...events.filter(matches).map(event => describeEvent(event, calendar)));
   hidden += google.filter(matches).length;
  }
  found.sort((a, b) => a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  const limit = args.limit || DEFAULT_LIMIT;
  return { from: first, to: last, events: found.slice(0, limit), ...(found.length > limit ? { total: found.length, truncated: true } : {}), ...(hidden ? { google_events_hidden: hidden } : {}) };
 }

 const calendar = calendarFor(args.calendar_id);
 const path = `/api/calendars/${encodeURIComponent(calendar.id)}/events`;
 const changes = {};
 for (const key of ['title', 'location', 'notes', 'category', 'color', 'is_todo', 'completed', 'is_cancelled']) if (args[key] !== undefined) changes[key] = args[key];
 if (args.reminder_minutes !== undefined) Object.assign(changes, { reminder_enabled: true, reminder_minutes: args.reminder_minutes });
 const exclusiveEnd = value => addDaysToDateString(dateArgument(value, 'end'), 1);
 const time = (value, label) => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) problem(`${label} must look like 2026-12-31T09:00`);
  try { return parseToUtcDate(value, calendar.timezone); } catch { return problem(`${label} is not a valid time`); }
 };

 if (name === 'create_event') {
  const allDay = args.all_day ?? (isValidDateString(args.start) && isValidDateString(args.end));
  const range = allDay
   ? { start: dateArgument(args.start, 'start'), end: exclusiveEnd(args.end) }
   : { start: time(args.start, 'start').toISOString(), end: time(args.end, 'end').toISOString() };
  const saved = await api('POST', path, {
   color: 'sage', notes: '', category: '', timezone: calendar.timezone, ...changes, ...range, all_day: allDay,
   ...(args.repeat ? { repeat_frequency: args.repeat.frequency, repeat_count: args.repeat.count } : {}),
  });
  return { created: saved.created, calendar_id: calendar.id, title: args.title, start: args.start, end: args.end, all_day: allDay };
 }

 const { events, google } = await load(calendar);
 const event = events.find(item => item.id === args.event_id)
  || problem(google.some(item => item.id === args.event_id) ? 'Events copied from Google are not available here.' : 'No such event. Use an id from list_events.');
 const target = `${path}/${encodeURIComponent(event.id)}`;
 const seriesScope = args.apply_to === 'this_and_future' ? 'future' : 'this';

 if (name === 'delete_event') {
  await api('DELETE', target, { version: event.version, series_scope: seriesScope });
  return { deleted: true, event: describeEvent(event, calendar), apply_to: args.apply_to || 'this' };
 }

 const allDay = args.all_day ?? event.all_day;
 let range;
 if (allDay !== event.all_day && (args.start === undefined || args.end === undefined)) problem('Changing all_day needs both start and end.');
 if (allDay) {
  const start = args.start === undefined ? event.start_date : dateArgument(args.start, 'start');
  const days = Math.round((Date.parse(event.end_date) - Date.parse(event.start_date)) / 86_400_000);
  range = { start, end: args.end !== undefined ? exclusiveEnd(args.end) : addDaysToDateString(start, days) };
 } else {
  const start = args.start === undefined ? new Date(event.start_at) : time(args.start, 'start');
  const end = args.end === undefined ? new Date(start.getTime() + (Date.parse(event.end_at) - Date.parse(event.start_at))) : time(args.end, 'end');
  range = { start: start.toISOString(), end: end.toISOString() };
 }
 await api('PUT', target, {
  title: event.title, color: event.color, notes: event.notes || '', category: event.category || '', timezone: calendar.timezone,
  ...changes, ...range, all_day: allDay, version: event.version, series_scope: seriesScope,
 });
 const updated = (await load(calendar)).events.find(item => item.id === event.id);
 return { updated: true, event: updated ? describeEvent(updated, calendar) : null };
}
