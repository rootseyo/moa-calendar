import { MAX_AMOUNT } from './public/event-money.js';

const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };

// undefined: leave as it is, null: remove, otherwise a checked { kind, amount, settled }.
export function parseEventMoney(value) {
 if (value === undefined || value === null) return value;
 if (typeof value !== 'object' || Array.isArray(value) || !['income', 'expense'].includes(value.kind)
  || !Number.isInteger(value.amount) || value.amount < 1 || value.amount > MAX_AMOUNT
  || (value.settled !== undefined && typeof value.settled !== 'boolean')) fail('금액을 확인해 주세요.');
 return { kind: value.kind, amount: value.amount, settled: value.settled ?? false };
}

const COLUMNS = 'kind, amount::float8 AS amount, settled';

export async function loadCalendarMoney({ all }, calendarId) {
 const rows = await all(`SELECT a.event_id, ${COLUMNS} FROM event_amounts a JOIN events e ON e.id=a.event_id WHERE e.calendar_id=$1`, calendarId);
 return new Map(rows.map(({ event_id, ...money }) => [event_id, money]));
}

export async function saveEventMoney(client, eventId, money) {
 if (money === undefined) return;
 if (money === null) return void await client.query('DELETE FROM event_amounts WHERE event_id=$1', [eventId]);
 await client.query(`INSERT INTO event_amounts(event_id,kind,amount,settled) VALUES($1,$2,$3,$4)
  ON CONFLICT(event_id) DO UPDATE SET kind=EXCLUDED.kind,amount=EXCLUDED.amount,settled=EXCLUDED.settled,updated_at=now()`, [eventId, money.kind, money.amount, money.settled]);
}

// Editing "this and future" events: carries a changed amount to the later ones.
// Each keeps its own paid/unpaid state, and nothing is touched when the amount itself did not change.
export async function saveSeriesMoney(client, { event, calendarId, money }) {
 if (money === undefined) return;
 const before = (await client.query(`SELECT ${COLUMNS} FROM event_amounts WHERE event_id=$1`, [event.id])).rows[0] || null;
 if ((before?.kind ?? null) === (money?.kind ?? null) && (before?.amount ?? null) === (money?.amount ?? null)) return;
 const later = `SELECT id FROM events WHERE calendar_id=$1 AND series_id=$2 AND id<>$3 AND ${event.all_day ? 'start_date>=$4::date' : 'start_at>=$4::timestamptz'}`;
 const params = [calendarId, event.series_id, event.id, event.all_day ? event.start_date : event.start_at];
 if (money === null) return void await client.query(`DELETE FROM event_amounts WHERE event_id IN (${later})`, params);
 await client.query(`INSERT INTO event_amounts(event_id,kind,amount) SELECT id,$5,$6 FROM (${later}) AS later
  ON CONFLICT(event_id) DO UPDATE SET kind=EXCLUDED.kind,amount=EXCLUDED.amount,updated_at=now()`, [...params, money.kind, money.amount]);
}
