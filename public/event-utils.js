import KoreanLunarCalendar from './vendor/korean-lunar-calendar.mjs';
import { DEFAULT_TIMEZONE, isValidDateString, normalizeTimeZone, utcToZonedLocal, zonedLocalToUtc } from './timezone.js';

export const EVENT_COLORS = ['sage','blue','peach','lavender','coral','rose','yellow','teal','orange','cyan','indigo','slate'];

// Treat input as a local wall-clock value, independent of the server timezone.
function parseLocalDateTime(value) {
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))throw new RangeError('날짜와 시간을 확인해 주세요.');
 const date=new Date(`${value}:00.000Z`);
 if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,16)!==value)throw new RangeError('날짜와 시간을 확인해 주세요.');
 return date;
}
export function isValidLocalDateTime(value) {
 try{parseLocalDateTime(value);return true;}catch{return false;}
}
export function shiftLocalDateTime(value,days=0,minutes=0) {
 const date=parseLocalDateTime(value);
 date.setUTCDate(date.getUTCDate()+days);
 date.setUTCMinutes(date.getUTCMinutes()+minutes);
 const shifted=date.toISOString().slice(0,16);
 if(!isValidLocalDateTime(shifted))throw new RangeError('날짜 범위를 확인해 주세요.');
 return shifted;
}
export function weeklyEventRanges(start,end,weeks=1) {
 if(!Number.isInteger(weeks)||weeks<1||weeks>52)throw new RangeError('반복 기간은 1~52주로 선택해 주세요.');
 if(!isValidLocalDateTime(start)||!isValidLocalDateTime(end)||end<=start)throw new RangeError('시작·종료 시간을 확인해 주세요.');
 return Array.from({length:weeks},(_,i)=>({start:shiftLocalDateTime(start,i*7),end:shiftLocalDateTime(end,i*7)}));
}

export function repeatEventRanges(start, end, { frequency = 'weekly', calendarType = 'solar', count = 1 } = {}) {
 if(!isValidLocalDateTime(start)||!isValidLocalDateTime(end)||end<=start)throw new RangeError('시작·종료 시간을 확인해 주세요.');
 if(!Number.isInteger(count))throw new RangeError('반복 횟수를 확인해 주세요.');
 if(frequency==='weekly'){
  if(count<1||count>52)throw new RangeError('반복 기간은 1~52주로 선택해 주세요.');
  return weeklyEventRanges(start,end,count);
 }
 if(frequency==='biweekly'){
  if(count<1||count>52)throw new RangeError('반복 횟수는 1~52회로 선택해 주세요.');
  return Array.from({length:count},(_,i)=>({start:shiftLocalDateTime(start,i*14),end:shiftLocalDateTime(end,i*14)}));
 }
 if(frequency==='weekdays'){
  if(count<1||count>60)throw new RangeError('평일 반복은 1~60회로 선택해 주세요.');
  const startEpoch = parseLocalDateTime(start).getTime();
  const endEpoch = parseLocalDateTime(end).getTime();
  const durationMinutes = Math.round((endEpoch - startEpoch) / 60000);
  const ranges = [];
  let cursor = start;
  let guard = 0;
  while(ranges.length < count && guard < 120){
   const d = parseLocalDateTime(cursor);
   const dow = d.getUTCDay();
   if(dow >= 1 && dow <= 5){
    ranges.push({ start: cursor, end: shiftLocalDateTime(cursor, 0, durationMinutes) });
   }
   cursor = shiftLocalDateTime(cursor, 1);
   guard++;
  }
  return ranges;
 }
 if(frequency==='monthly_last'){
  if(count<1||count>36)throw new RangeError('반복 기간은 1~36개월로 선택해 주세요.');
  const [startDateStr, startTimeStr] = start.split('T');
  const [baseY, baseM] = startDateStr.split('-').map(Number);
  const startEpoch = parseLocalDateTime(start).getTime();
  const endEpoch = parseLocalDateTime(end).getTime();
  const durationMinutes = Math.round((endEpoch - startEpoch) / 60000);
  const ranges = [];
  for(let i = 0; i < count; i++){
   const totalM = (baseM - 1) + i;
   const targetY = baseY + Math.floor(totalM / 12);
   const targetM = (totalM % 12) + 1;
   const lastD = new Date(Date.UTC(targetY, targetM, 0)).getUTCDate();
   const dateStr = `${targetY}-${String(targetM).padStart(2,'0')}-${String(lastD).padStart(2,'0')}`;
   const newStart = `${dateStr}T${startTimeStr}`;
   ranges.push({ start: newStart, end: shiftLocalDateTime(newStart, 0, durationMinutes) });
  }
  return ranges;
 }
 if(frequency==='monthly'){
  if(count<1||count>36)throw new RangeError('반복 기간은 1~36개월로 선택해 주세요.');
 }else if(frequency==='yearly'){
  if(count<1||count>10)throw new RangeError('반복 기간은 1~10년으로 선택해 주세요.');
 }else{
  throw new RangeError('반복 주기를 확인해 주세요.');
 }

 const [startDateStr, startTimeStr] = start.split('T');
 const startEpoch = parseLocalDateTime(start).getTime();
 const endEpoch = parseLocalDateTime(end).getTime();
 const durationMinutes = Math.round((endEpoch - startEpoch) / 60000);

 const ranges = [];
 const cal = new KoreanLunarCalendar();

 for (let i = 0; i < count; i++) {
  if (i === 0) {
   ranges.push({ start, end });
   continue;
  }
  let targetDateStr;
  if (frequency === 'monthly') {
   if (calendarType === 'lunar') {
    const [baseY, baseM, baseD] = startDateStr.split('-').map(Number);
    cal.setSolarDate(baseY, baseM, baseD);
    const lunar = cal.getLunarCalendar();
    let curY = lunar.year, curM = lunar.month, isLeap = lunar.intercalation;
    const targetDay = lunar.day;
    for (let step = 0; step < i; step++) {
     const leapM = cal.getLunarIntercalationMonth(cal.getLunarData(curY));
     if (!isLeap && leapM === curM) isLeap = true;
     else { isLeap = false; curM++; if (curM > 12) { curM = 1; curY++; } }
    }
    const maxD = cal.getLunarMonthDays(curY, curM, isLeap);
    cal.setLunarDate(curY, curM, Math.min(targetDay, maxD), isLeap);
    const sol = cal.getSolarCalendar();
    targetDateStr = sol.year + '-' + String(sol.month).padStart(2, '0') + '-' + String(sol.day).padStart(2, '0');
   } else {
    const [baseY, baseM, baseD] = startDateStr.split('-').map(Number);
    const totalM = (baseM - 1) + i;
    const targetY = baseY + Math.floor(totalM / 12);
    const targetM = (totalM % 12) + 1;
    const maxD = new Date(Date.UTC(targetY, targetM, 0)).getUTCDate();
    targetDateStr = targetY + '-' + String(targetM).padStart(2, '0') + '-' + String(Math.min(baseD, maxD)).padStart(2, '0');
   }
  } else if (frequency === 'yearly') {
   if (calendarType === 'lunar') {
    const [baseY, baseM, baseD] = startDateStr.split('-').map(Number);
    cal.setSolarDate(baseY, baseM, baseD);
    const lunar = cal.getLunarCalendar();
    const targetY = lunar.year + i;
    const targetM = lunar.month;
    let targetLeap = lunar.intercalation;
    const leapM = cal.getLunarIntercalationMonth(cal.getLunarData(targetY));
    if (targetLeap && leapM !== targetM) targetLeap = false;
    const maxD = cal.getLunarMonthDays(targetY, targetM, targetLeap);
    if (!cal.setLunarDate(targetY, targetM, Math.min(lunar.day, maxD), targetLeap)) {
     cal.setLunarDate(targetY, targetM, Math.min(lunar.day, maxD), false);
    }
    const sol = cal.getSolarCalendar();
    targetDateStr = sol.year + '-' + String(sol.month).padStart(2, '0') + '-' + String(sol.day).padStart(2, '0');
   } else {
    const [baseY, baseM, baseD] = startDateStr.split('-').map(Number);
    const targetY = baseY + i;
    const maxD = new Date(Date.UTC(targetY, baseM, 0)).getUTCDate();
    targetDateStr = targetY + '-' + String(baseM).padStart(2, '0') + '-' + String(Math.min(baseD, maxD)).padStart(2, '0');
   }
  }
  const newStart = targetDateStr + 'T' + startTimeStr;
  const newEnd = shiftLocalDateTime(newStart, 0, durationMinutes);
  ranges.push({ start: newStart, end: newEnd });
 }
 return ranges;
}

// Timezone- and DST-aware recurring event expansion.
// - All-day events expand purely on YYYY-MM-DD calendar dates (no timezone conversion).
// - Timed events preserve the local wall-clock start time in `timeZone` across DST transitions
//   and preserve the exact elapsed duration (endAt - startAt) for each occurrence in UTC.
export function repeatUtcEventRanges({
 startAt = null,
 endAt = null,
 startDate = null,
 endDate = null,
 allDay = false,
 frequency = 'weekly',
 calendarType = 'solar',
 count = 1,
 timeZone = DEFAULT_TIMEZONE,
} = {}) {
 if (allDay) {
  if (!isValidDateString(startDate) || !isValidDateString(endDate) || endDate <= startDate) {
   throw new RangeError('시작·종료 날짜를 확인해 주세요.');
  }
  const localRanges = repeatEventRanges(`${startDate}T00:00`, `${endDate}T00:00`, { frequency, calendarType, count });
  return localRanges.map(r => ({
   allDay: true,
   startAt: null,
   endAt: null,
   startDate: r.start.slice(0, 10),
   endDate: r.end.slice(0, 10),
   start: r.start,
   end: r.end,
  }));
 }
 const tz = normalizeTimeZone(timeZone);
 const startDateObj = startAt instanceof Date ? startAt : new Date(startAt);
 const endDateObj = endAt instanceof Date ? endAt : new Date(endAt);
 if (!Number.isFinite(startDateObj.getTime()) || !Number.isFinite(endDateObj.getTime()) || endDateObj <= startDateObj) {
  throw new RangeError('시작·종료 시간을 확인해 주세요.');
 }
 const durationMs = endDateObj.getTime() - startDateObj.getTime();
 const localStart = utcToZonedLocal(startDateObj, tz);
 const dummyDurationMin = Math.max(1, Math.round(durationMs / 60000));
 const localEnd = shiftLocalDateTime(localStart, 0, dummyDurationMin);
 const localRanges = repeatEventRanges(localStart, localEnd, { frequency, calendarType, count });
 return localRanges.map((r, idx) => {
  const occStart = idx === 0 ? startDateObj : zonedLocalToUtc(r.start, tz);
  const occEnd = new Date(occStart.getTime() + durationMs);
  return {
   allDay: false,
   startAt: occStart.toISOString(),
   endAt: occEnd.toISOString(),
   startDate: null,
   endDate: null,
   start: occStart.toISOString(),
   end: occEnd.toISOString(),
  };
 });
}

export function calculateDdayDiff(targetDateStr, todayDateStr) {
 if (typeof targetDateStr !== 'string' || typeof todayDateStr !== 'string') return NaN;
 const tPart = targetDateStr.slice(0, 10);
 const bPart = todayDateStr.slice(0, 10);
 if (!/^\d{4}-\d{2}-\d{2}$/.test(tPart) || !/^\d{4}-\d{2}-\d{2}$/.test(bPart)) return NaN;
 const [tY, tM, tD] = tPart.split('-').map(Number);
 const [bY, bM, bD] = bPart.split('-').map(Number);
 const tUtc = Date.UTC(tY, tM - 1, tD);
 const bUtc = Date.UTC(bY, bM - 1, bD);
 return Math.round((tUtc - bUtc) / 86400000);
}

export function formatDdayLabel(targetDateStr, todayDateStr) {
 const diff = calculateDdayDiff(targetDateStr, todayDateStr);
 if (!Number.isFinite(diff)) return '';
 if (diff === 0) return 'D-Day';
 if (diff > 0) return `D-${diff}`;
 return `D+${Math.abs(diff)}`;
}

export function sortDdayEvents(ddayEvents = [], orderedIds = []) {
 const orderMap = new Map();
 if (Array.isArray(orderedIds)) {
  orderedIds.forEach((id, idx) => {
   if (typeof id === 'string' && !orderMap.has(id)) orderMap.set(id, idx);
  });
 }
 return ddayEvents.filter(e => e && e.is_dday).sort((a, b) => {
  const idxA = orderMap.has(a.id) ? orderMap.get(a.id) : Number.MAX_SAFE_INTEGER;
  const idxB = orderMap.has(b.id) ? orderMap.get(b.id) : Number.MAX_SAFE_INTEGER;
  if (idxA !== idxB) return idxA - idxB;
  return String(a.start || '').localeCompare(String(b.start || '')) || String(a.id || '').localeCompare(String(b.id || ''));
 });
}

export function moveDdayOrder(ddayEvents = [], orderedIds = [], eventId, stepOrTargetId) {
 const sorted = sortDdayEvents(ddayEvents, orderedIds).map(e => e.id);
 const fromIdx = sorted.indexOf(eventId);
 if (fromIdx === -1) return sorted;
 if (typeof stepOrTargetId === 'number') {
  const toIdx = fromIdx + stepOrTargetId;
  if (toIdx < 0 || toIdx >= sorted.length) return sorted;
  const temp = sorted[fromIdx];
  sorted[fromIdx] = sorted[toIdx];
  sorted[toIdx] = temp;
  return sorted;
 }
 if (typeof stepOrTargetId === 'string') {
  const toIdx = sorted.indexOf(stepOrTargetId);
  if (toIdx === -1 || toIdx === fromIdx) return sorted;
  sorted.splice(fromIdx, 1);
  sorted.splice(toIdx, 0, eventId);
  return sorted;
 }
 return sorted;
}

export function resolveAdjustedEndDateTime(start, end, allDay = false) {
 if (allDay) {
  if (typeof start === 'string' && start && (!end || end < start)) return start;
  return end || '';
 }
 if (!isValidLocalDateTime(start)) return end || '';
 if (isValidLocalDateTime(end) && start < end) {
  return end;
 }
 try {
  return shiftLocalDateTime(start, 0, 60);
 } catch {
  return end || '';
 }
}

export function compareEventsBySortOrder(a, b) {
 const aOrder = Number.isInteger(a?.sort_order) ? a.sort_order : Number.MAX_SAFE_INTEGER;
 const bOrder = Number.isInteger(b?.sort_order) ? b.sort_order : Number.MAX_SAFE_INTEGER;
 if (aOrder !== bOrder) return aOrder - bOrder;
 const aAllDay = Number(Boolean(a?.all_day));
 const bAllDay = Number(Boolean(b?.all_day));
 if (aAllDay !== bAllDay) return bAllDay - aAllDay;
 const startCmp = String(a?.start || '').localeCompare(String(b?.start || ''));
 if (startCmp !== 0) return startCmp;
 return String(a?.id || '').localeCompare(String(b?.id || ''));
}

export function reorderEventIds(orderedIds = [], draggedId, targetId, position = 'before') {
 if (!Array.isArray(orderedIds) || !draggedId || !targetId || draggedId === targetId) return null;
 const list = [...orderedIds];
 const fromIdx = list.indexOf(draggedId);
 const targetIdx = list.indexOf(targetId);
 if (fromIdx === -1 || targetIdx === -1) return null;
 list.splice(fromIdx, 1);
 const nextTargetIdx = list.indexOf(targetId);
 const insertIdx = position === 'after' ? nextTargetIdx + 1 : nextTargetIdx;
 list.splice(insertIdx, 0, draggedId);
 if (list.every((id, idx) => id === orderedIds[idx])) return null;
 return list;
}

export function moveEventIdByStep(orderedIds = [], eventId, delta = 0) {
 if (!Array.isArray(orderedIds) || !eventId || !Number.isInteger(delta) || delta === 0) return null;
 const list = [...orderedIds];
 const fromIdx = list.indexOf(eventId);
 const toIdx = fromIdx + delta;
 if (fromIdx === -1 || toIdx < 0 || toIdx >= list.length) return null;
 const [item] = list.splice(fromIdx, 1);
 list.splice(toIdx, 0, item);
 return list;
}

// Matches the title, category, location, notes and assignee. Title matches come first.
export function searchEvents(list = [], query = '', { locale, assigneeName = () => '', limit = 12 } = {}) {
  const needle = String(query).trim().toLocaleLowerCase(locale);
  if (!needle) return [];
  const has = value => String(value || '').toLocaleLowerCase(locale).includes(needle);
  const inTitle = [], elsewhere = [];
  for (const item of list) {
    if (has(item.title)) inTitle.push(item);
    else if (has(item.category) || has(item.location) || has(item.notes) || has(assigneeName(item))) elsewhere.push(item);
  }
  return [...inTitle, ...elsewhere].slice(0, limit);
}
