import { randomUUID } from 'node:crypto';
import { isValidLocalDateTime } from './public/event-utils.js';

const validMonth = value => typeof value === 'string' && /^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(value);
const validDate = value => typeof value === 'string' && !value.startsWith('0000') && isValidLocalDateTime(value + 'T00:00');
const validPeriod = value => validMonth(value) || validDate(value);
const fields = 'id,title,period,content,version,updated_at,legacy';

export async function handleWikiPosts({req, res, url, calendarId, postId, user, all, transaction, body, json, fail, broadcast}) {
 const {method} = req;
 if (method === 'GET') {
  if (postId) {
   const [post] = await all(`SELECT ${fields} FROM calendar_wiki_entries WHERE calendar_id=$1 AND id=$2`,calendarId,postId);
   if (!post) fail(404,'Wiki 글을 찾을 수 없습니다.');
   return json(post);
  }
  const month = url.searchParams.get('month'), date = url.searchParams.get('date');
  if ((month !== null && !validMonth(month)) || (date !== null && !validDate(date))) fail(400,'Wiki 날짜를 확인해 주세요.');
  const rows = await all(`SELECT ${fields} FROM calendar_wiki_entries WHERE calendar_id=$1
   AND ($2::text IS NULL OR left(period,7)=$2) AND ($3::text IS NULL OR period=$3)
   ORDER BY period DESC,updated_at DESC,id`,calendarId,month,date);
  return json(rows);
 }

 const creating = method === 'POST' && !postId;
 if (!creating && !(method === 'PATCH' && postId)) {
  res.setHeader('Allow', postId ? 'GET, PATCH' : 'GET, POST');
  fail(405,'허용되지 않은 요청입니다.');
 }
 const payload = await body(req);
 if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
     (payload.content !== undefined && (typeof payload.content !== 'string' || payload.content.length > 5000)) ||
     (!creating && (!Number.isInteger(payload.version) || payload.version < 1))) fail(400,'Wiki 글의 입력값을 확인해 주세요.');

 const legacy = /^(day|month)-(\d{4}-\d{2}(?:-\d{2})?)$/.exec(postId || '');
 const result = await transaction(async client => {
  const rows = async (sql, ...values) => (await client.query(sql,values)).rows;
  await rows("SELECT id FROM calendars WHERE id=$1 AND status='ACTIVE' FOR UPDATE",calendarId);
  const [membership] = await rows("SELECT m.role FROM members m JOIN calendars c ON c.id=m.calendar_id WHERE m.calendar_id=$1 AND m.user_id=$2 AND c.status='ACTIVE' FOR SHARE OF m",calendarId,user.id);
  if (!membership || membership.role === 'viewer') fail(403,'메모를 수정할 권한이 없습니다.');
  let current;
  if (!creating) {
   [current] = await rows(`SELECT ${fields} FROM calendar_wiki_entries WHERE calendar_id=$1 AND id=$2`,calendarId,postId);
   if (!current) fail(404,'Wiki 글을 찾을 수 없습니다.');
   if (current.version !== payload.version) fail(409,'다른 사람이 메모를 변경했어요. 취소를 눌러 최신 내용을 확인한 후 다시 수정해 주세요.');
  }
  const content = (payload.content ?? current?.content ?? '').trim();
  if (legacy) {
   if (payload.title !== undefined || payload.period !== undefined) fail(400,'Wiki 글의 입력값을 확인해 주세요.');
   const monthly = legacy[1] === 'month';
   const table = monthly ? 'calendar_month_notes' : 'calendar_notes';
   const column = monthly ? 'month' : 'date';
   const [saved] = await rows(`UPDATE ${table} SET content=$1,updated_by=$2,updated_at=now(),version=version+1
    WHERE calendar_id=$3 AND ${column}=$4 RETURNING content,version,updated_at`,content,user.id,calendarId,current.period);
   return {...current,...saved};
  }

  const title = payload.title === undefined ? current?.title : typeof payload.title === 'string' ? payload.title.trim() : '';
  const period = payload.period === undefined ? current?.period : payload.period;
  if (!title || title.length > 120 || !validPeriod(period)) fail(400,'Wiki 제목과 날짜를 확인해 주세요.');
  if (creating) {
   const [saved] = await rows(`INSERT INTO calendar_wiki_posts(id,calendar_id,title,period,content,updated_by)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id,title,period,content,version,updated_at`,randomUUID(),calendarId,title,period,content,user.id);
   return {...saved,legacy:false};
  }
  const [saved] = await rows(`UPDATE calendar_wiki_posts SET title=$1,period=$2,content=$3,updated_by=$4,updated_at=now(),version=version+1
   WHERE calendar_id=$5 AND id=$6 RETURNING id,title,period,content,version,updated_at`,title,period,content,user.id,calendarId,postId);
  return {...saved,legacy:false};
 });
 broadcast(calendarId, legacy ? (legacy[1] === 'day' ? 'notes' : 'month-notes') : 'wiki-posts');
 if (creating) res.setHeader('Location',`/api/calendars/${calendarId}/wiki-posts/${result.id}`);
 return json(result,creating ? 201 : 200);
}
