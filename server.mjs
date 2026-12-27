import { handleWikiPosts } from './wiki-posts.mjs';
import http from 'node:http';
import { createInternalApi, handleMcp } from './mcp-server.mjs';
import { clientAddress } from './client-address.mjs';
import { createAttemptLimiter } from './login-limit.mjs';
import { handleOAuthClient, handleOAuthConsent } from './mcp-oauth.mjs';
import { createMcpToken, listMcpTokens, revokeMcpToken } from './mcp-tokens.mjs';
import { loadCalendarMoney, parseEventMoney, saveEventMoney, saveSeriesMoney } from './event-money.mjs';
import { overLimit } from './rate-limit.mjs';
import { recordUsageClicks } from './usage-clicks.mjs';
import { db, query, transaction } from './db.mjs';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { servePublicPage } from './public-pages.mjs';
import { GOOGLE_CALENDAR_LIST_SCOPE, GOOGLE_CALENDAR_SCOPE, hasCalendarScope, encryptToken, decryptToken, encryptSecret, decryptSecret, safeReturnPath } from './google-tokens.mjs';
import { EVENT_COLORS, isValidLocalDateTime, weeklyEventRanges, repeatEventRanges, repeatUtcEventRanges } from './public/event-utils.js';
import {
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  normalizeTimeZone,
  resolveTimeZone,
  todayInTimeZone,
  dayRangeUtc,
  addDaysToDateString,
  parseToUtcDate,
  isValidDateString,
  formatDateValue,
  projectEventToTimeZone,
} from './public/timezone.js';
import { WEATHER_PRESET_LOCATIONS, buildOpenMeteoForecastUrl, buildOpenMeteoGeocodingUrl, getWeatherInfo } from './public/weather.js';
import { discoverICloudCalendars, hexToClosestDwmColor } from './caldav.mjs';
import { createSyncEngine } from './caldav-sync.mjs';
import { createCalendarMigration } from './calendar-migration.mjs';
import {createCalendarMoveQueue} from './calendar-moves.mjs';
import {hashPassword,verifyPassword,normalizeEmail,validEmail} from './local-auth.mjs';
import {SESSION_TTL_SECONDS,shouldRenewSession} from './session-policy.mjs';
import {createSession,extendSession,listLoginSessions,revokeLoginSession,revokeOtherLoginSessions,startSessionCleanup} from './login-sessions.mjs';
import { parseEnvironment, getWeekRange, getMonthRange, renderSharedScheduleHtml } from './schedule-shares.mjs';
import { ALLOWED_REACTION_EMOJIS, renderPollPageHtml, recordCalendarActivity } from './schedule-polls.mjs';
import {
  requestPasswordReset,
  completePasswordReset,
  deleteUserAccount,
  getCalendarIcalFeed,
  rotateCalendarIcalFeed,
  revokeCalendarIcalFeed,
  loadCalendarEventsByFeedToken
} from './account-and-feeds.mjs';
import {
  listMessageContacts,
  listDirectMessages,
  sendDirectMessage,
  markDirectMessageRead,
  deleteDirectMessage,
  listTaskBoardCards,
  createTaskBoardCard,
  updateTaskBoardCard,
  reorderTaskBoardCards,
  deleteTaskBoardCard,
  applyTaskMentions,
  syncTodoEventCard
} from './messages-and-tasks.mjs';
import { formatIcsCalendar } from './ical.mjs';
import { listShareLinks, createShareLink, updateShareLink, revokeShareLink, deleteShareLink, loadCustomerLink, recordLinkView, monthWindow, loadLinkEvents, loadIcsEvents, loadAssigneeNames, pickLanguage, renderCustomerSharePage, renderCustomerShareGone, renderEventsSection, shareLinkCsp, createShareStreamHub, setWorkspaceLogo, clearWorkspaceLogo, workspaceLogoInfo, todayIn } from './customer-shares.mjs';
import { listWorkspaces, createWorkspace, getWorkspace, updateWorkspace, renameWorkspace, createWorkspaceInvite, revokeWorkspaceInvite, acceptWorkspaceInvite, updateWorkspaceMemberRole, removeWorkspaceMember, calendarWorkspaceFor, transferCalendarOwnership, joinCalendarWorkspaceAsGuest } from './workspaces.mjs';
import {
  getVapidPublicKey,
  savePushSubscription,
  linkPushSubscription,
  deletePushSubscription,
  sendPushToUser,
  notifyCalendarActivity,
  buildDailyBriefingMessage,
  getDateAndTimeInTimeZone,
  getKstDateAndTime,
  startReminderWorker
} from './push-notifications.mjs';
const port = Number(process.env.PORT || 3000);
const origin = process.env.APP_URL || `http://localhost:${port}`;
const demo = process.env.DEMO_MODE === 'true' && process.env.NODE_ENV !== 'production';
const all = async (q,...p) => (await query(q,p)).rows;
const one = async (q,...p) => (await query(q,p)).rows[0];
const run = (q,...p) => query(q,p);
const token = () => randomBytes(32).toString('base64url');
const hash = x => createHash('sha256').update(x).digest('hex');
const clients = new Map();
const attempt=createAttemptLimiter();
function presence(id,viewer) { return [...clients.values()].filter(c=>c.calendar===id).map(c=>({id:c.id,name:c.user.name,joined:c.joined,is_current:c.session===viewer?.session,can_end:viewer?.role==='owner'&&c.session!==viewer.session})); }
const shareStreams=createShareStreamHub();
function broadcast(id,event='change') { for(const c of clients.values()) if(c.calendar===id) c.res.write(`event: ${event}\ndata: ${JSON.stringify(event==='presence'?presence(id,c):{})}\n\n`); if(event==='change')shareStreams.notify(id); }
let calendarMoves;
const syncEngine = createSyncEngine({
  hasPendingMove: id=>calendarMoves?.hasPending(id)??false,
  dbQuery: query,
  dbTransaction: transaction,
  broadcastFn: broadcast,
});
calendarMoves=createCalendarMoveQueue({query,engine:syncEngine,broadcast});
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
async function member(ident,user) { const m=await one("SELECT c.id, c.name, m.role, w.timezone AS workspace_timezone FROM calendars c JOIN members m ON m.calendar_id=c.id JOIN users u ON u.id=m.user_id LEFT JOIN workspaces w ON w.id=c.workspace_id WHERE (c.id=$1 OR c.slug=$1) AND m.user_id=$2 AND c.status='ACTIVE' AND u.status='ACTIVE'",ident,user.id); if(!m) fail(403,'이 캘린더에 접근할 권한이 없습니다.'); return m; }
function calendarMembers(id) {
 return all("SELECT u.id,u.name,m.role FROM members m JOIN users u ON u.id=m.user_id WHERE m.calendar_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 ELSE 1 END,u.name,u.id",id);
}
// For team calendars, only workspace admins/members can be made calendar administrators.
// can_own=false with workspace_role null means outside the workspace, 'guest' means a guest.
async function calendarOwnerEligibility(id) {
 const rows=await all("SELECT m.user_id,w.kind,wm.role AS workspace_role FROM members m JOIN calendars c ON c.id=m.calendar_id JOIN workspaces w ON w.id=c.workspace_id LEFT JOIN workspace_members wm ON wm.workspace_id=w.id AND wm.user_id=m.user_id WHERE m.calendar_id=$1",id);
 return {team:rows[0]?.kind==='team',byUser:new Map(rows.map(r=>[r.user_id,{workspace_role:r.workspace_role||null,can_own:r.kind!=='team'||r.workspace_role==='admin'||r.workspace_role==='member'}]))};
}
async function lockEventAssignee(client, calendarId, assigneeId) {
 if(assigneeId===null)return;
 const membership=await client.query('SELECT 1 FROM members WHERE calendar_id=$1 AND user_id=$2 FOR KEY SHARE',[calendarId,assigneeId]);
 if(!membership.rowCount)fail(400,'담당자는 이 캘린더의 멤버여야 합니다.');
}
async function administratorTask(id,user,work){
 return transaction(async client=>{
  const mem=(await client.query("SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2 FOR UPDATE",[id,user.id])).rows[0];
  if(mem?.role!=='owner')fail(403,'관리자만 사용할 수 있는 기능입니다.');
  return work(client);
 });
}
async function writeAccess(ident,user) {
 const m=await member(ident,user);
 if(m.role==='viewer')fail(403,'읽기 전용 멤버는 일정을 수정할 수 없습니다.');
 const readOnly=await one("SELECT 1 FROM calendars c WHERE c.id=$1 AND (c.source_provider='google' OR EXISTS(SELECT 1 FROM external_calendars ec WHERE ec.calendar_id=c.id AND (ec.is_read_only OR ec.sync_direction='read_only'))) ",m.id);
 if(readOnly)fail(403,'읽기 전용 캘린더입니다. 기본 캘린더에 일정을 복사해 주세요.');
}
function cookie(name,value,age) { return `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${origin.startsWith('https:')?'; Secure':''}`; }
async function signIn(req,res,id,name) { await run('INSERT INTO users(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET updated_at=now()',id,name); const account=await one('SELECT status FROM users WHERE id=$1',id);if(account.status!=='ACTIVE')fail(403,'이용이 정지된 계정입니다.');const t=token(); await createSession({run},{tokenHash:hash(t),userId:id,userAgent:req.headers['user-agent']}); res.setHeader('Set-Cookie',cookie('session',t,SESSION_TTL_SECONDS)); }
async function renewSession(req,res,sessionToken,user) {
 if(user.session_last_used_at&&!shouldRenewSession(user.expires))return;
 try{
  if(await extendSession({run},{tokenHash:hash(sessionToken),userAgent:req.headers['user-agent']}))res.setHeader('Set-Cookie',cookie('session',sessionToken,SESSION_TTL_SECONDS));
 }catch(e){console.warn('Session renewal failed:',e.message);}
}
function endSessionStreams(tokens) {
 const ended=new Set(tokens),affected=new Set();
 for(const [cid,c] of clients)if(ended.has(c.session)){clients.delete(cid);affected.add(c.calendar);c.res.write('event: session-ended\ndata: {"reason":"device-logout"}\n\n');c.res.end();}
 for(const calendarId of affected)broadcast(calendarId,'presence');
}
const providers = {
 google:{auth:'https://accounts.google.com/o/oauth2/v2/auth',token:'https://oauth2.googleapis.com/token',info:'https://openidconnect.googleapis.com/v1/userinfo',scope:'openid',calendarScope:`openid ${GOOGLE_CALENDAR_SCOPE} ${GOOGLE_CALENDAR_LIST_SCOPE}`,id:process.env.GOOGLE_CLIENT_ID,secret:process.env.GOOGLE_CLIENT_SECRET},
 kakao:{auth:'https://kauth.kakao.com/oauth/authorize',token:'https://kauth.kakao.com/oauth/token',info:'https://kapi.kakao.com/v2/user/me',scope:'profile_nickname',id:process.env.KAKAO_CLIENT_ID,secret:process.env.KAKAO_CLIENT_SECRET}
};
async function getLinkedAccounts(userId) {
 try {
  const rows = await all('SELECT provider, created_at FROM user_accounts WHERE user_id=$1', userId);
  return rows.map(r=>r.provider);
 } catch { return []; }
}
async function clearGoogleCalendar(userId) {
 return transaction(async client=>{
  await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[userId]);
  const {rows}=await client.query("SELECT access_token,refresh_token FROM user_accounts WHERE user_id=$1 AND provider='google' FOR UPDATE",[userId]);
  await client.query("UPDATE user_accounts SET access_token=NULL,refresh_token=NULL,token_expires=NULL,token_scope='',updated_at=now() WHERE user_id=$1 AND provider='google'",[userId]);
  await client.query('UPDATE users SET google_calendar_generation=google_calendar_generation+1 WHERE id=$1',[userId]);
  await client.query("DELETE FROM oauth WHERE linked_user_id=$1 AND provider='google'",[userId]);
  return rows;
 });
}
async function getValidGoogleAccessToken(userId) {
 const acc=await one("SELECT a.*,u.google_calendar_generation FROM user_accounts a JOIN users u ON u.id=a.user_id WHERE a.user_id=$1 AND a.provider='google'",userId);
 if(!acc||!hasCalendarScope(acc.token_scope))return null;
 if(acc.access_token&&Number(acc.token_expires)>Date.now()+60000)return decryptToken(acc.access_token,userId);
 if(!acc.refresh_token)return null;
 const tokenRes=await fetch(providers.google.token,{
  method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
  body:new URLSearchParams({grant_type:'refresh_token',refresh_token:decryptToken(acc.refresh_token,userId),client_id:providers.google.id,client_secret:providers.google.secret}),signal:AbortSignal.timeout(10000)
 });
 const data=await tokenRes.json();
 if(!tokenRes.ok||!data.access_token){
  if(data.error==='invalid_grant')await run("UPDATE user_accounts SET access_token=NULL,refresh_token=NULL,token_expires=NULL,token_scope='' WHERE user_id=$1 AND provider='google' AND refresh_token=$2",userId,acc.refresh_token);
  return null;
 }
 if(data.scope&&!hasCalendarScope(data.scope))return null;
 const result=await run("UPDATE user_accounts SET access_token=$1,token_expires=$2,updated_at=now() WHERE user_id=$3 AND provider='google' AND refresh_token=$4 AND EXISTS(SELECT 1 FROM users WHERE id=$3 AND google_calendar_generation=$5)",encryptToken(data.access_token,userId),Date.now()+Number(data.expires_in||3600)*1000,userId,acc.refresh_token,acc.google_calendar_generation);
 return result.rowCount?data.access_token:null;
}
const calendarMigration=createCalendarMigration({query,transaction,getGoogleToken:getValidGoogleAccessToken,broadcast});
const weatherForecastCache=new Map();
const weatherLocationCache=new Map();
const FUNNEL_EVENTS=new Set([
 'sandbox_start',
 'signup_complete',
 'first_event_created',
 'invite_created',
 'invite_accepted',
 'share_link_created',
 'share_cta_clicked',
 'template_calendar_created',
 'share_import_completed'
]);
function resolveFeedbackEndpoint(){
 const explicit=String(process.env.FEEDBACK_ENDPOINT||'').trim();
 if(explicit)return explicit;
 const analytics=String(process.env.ANALYTICS_ENDPOINT||'').trim();
 if(analytics){
  try{return `${new URL(analytics).origin}/api/feedback`;}catch{}
 }
 return 'https://admin.brightnetworks.kr/api/feedback';
}
function resolveAnalyticsEndpoint(){
 let ep=String(process.env.ANALYTICS_ENDPOINT||'').trim();
 if(!ep)return '';
 if(!ep.includes('analytics/collect'))ep=`${ep.replace(/\/$/,'')}/api/analytics/collect`;
 return ep;
}
async function ensureDefaultCalendar(client,userId,name='내 캘린더'){
 const existing=(await client.query('SELECT 1 FROM members WHERE user_id=$1 LIMIT 1',[userId])).rows[0];
 if(existing)return null;
 const id=randomUUID(),slug=randomBytes(4).toString('hex');
 await client.query('INSERT INTO calendars(id,name,owner,slug) VALUES($1,$2,$3,$4)',[id,name,userId,slug]);
 await client.query('INSERT INTO members(calendar_id,user_id,role) VALUES($1,$2,$3)',[id,userId,'owner']);
 return {id,slug,name};
}
async function loadShareWithEvents(shareToken){
 const share=await one(`
  SELECT s.*, u.name as owner_name, u.timezone as owner_timezone, c.name as calendar_name, w.timezone as workspace_timezone
  FROM schedule_shares s
  JOIN users u ON u.id = s.user_id
  LEFT JOIN calendars c ON c.id = s.calendar_id
  LEFT JOIN workspaces w ON w.id = c.workspace_id
  WHERE s.token = $1
 `,shareToken);
 if(!share)return {share:null,isExpired:false,isRevoked:false,events:[],timeZone:DEFAULT_TIMEZONE};
 const timeZone=normalizeTimeZone(share.workspace_timezone||share.owner_timezone,DEFAULT_TIMEZONE);
 const isExpired=Boolean(share.expires_at&&new Date(share.expires_at)<new Date());
 const isRevoked=Boolean(share.is_revoked);
 if(isExpired||isRevoked)return {share:{...share,workspace_timezone:timeZone},isExpired,isRevoked,events:[],timeZone};
 const targetDateStr=share.target_date instanceof Date
  ?share.target_date.toISOString().slice(0,10)
  :String(share.target_date).slice(0,10);
 let fromDate,toDateExclusive;
 if(share.period==='day'){
  fromDate=targetDateStr;
  toDateExclusive=addDaysToDateString(targetDateStr,1);
 }else if(share.period==='week'){
  const {monStr,nextMonStr}=getWeekRange(targetDateStr);
  fromDate=monStr;
  toDateExclusive=nextMonStr;
 }else{
  const {firstDay,nextMonthFirstDay}=getMonthRange(targetDateStr);
  fromDate=firstDay;
  toDateExclusive=nextMonthFirstDay;
 }
 const {startIso:rangeStartUtc,endIso:rangeEndUtc}=dayRangeUtc(fromDate,toDateExclusive,timeZone);
 let events=[];
 if(share.calendar_id){
  events=await all(`
   SELECT e.*, to_char(e.start_date,'YYYY-MM-DD') AS start_date, to_char(e.end_date,'YYYY-MM-DD') AS end_date
   FROM events e
   JOIN calendars c ON c.id=e.calendar_id
   WHERE e.calendar_id = $1
     AND (
       (e.all_day AND e.start_date < $3::date AND e.end_date > $2::date)
       OR (NOT e.all_day AND e.start_at < $5::timestamptz AND e.end_at > $4::timestamptz)
     )
     AND (e.is_cancelled IS NOT TRUE)
     AND c.status = 'ACTIVE'
   ORDER BY COALESCE(e.start_date, (e.start_at AT TIME ZONE $6)::date), e.sort_order ASC NULLS LAST, COALESCE(e.start_at, (e.start_date::timestamp AT TIME ZONE $6)), e.title
  `,share.calendar_id,fromDate,toDateExclusive,rangeStartUtc,rangeEndUtc,timeZone);
 }else{
  events=await all(`
   SELECT e.*, to_char(e.start_date,'YYYY-MM-DD') AS start_date, to_char(e.end_date,'YYYY-MM-DD') AS end_date
   FROM events e
   JOIN members m ON m.calendar_id = e.calendar_id
   JOIN calendars c ON c.id = e.calendar_id
   WHERE m.user_id = $1
     AND (
       (e.all_day AND e.start_date < $3::date AND e.end_date > $2::date)
       OR (NOT e.all_day AND e.start_at < $5::timestamptz AND e.end_at > $4::timestamptz)
     )
     AND (e.is_cancelled IS NOT TRUE)
     AND c.status = 'ACTIVE'
   ORDER BY COALESCE(e.start_date, (e.start_at AT TIME ZONE $6)::date), e.sort_order ASC NULLS LAST, COALESCE(e.start_at, (e.start_date::timestamp AT TIME ZONE $6)), e.title
  `,share.user_id,fromDate,toDateExclusive,rangeStartUtc,rangeEndUtc,timeZone);
 }
 return {share:{...share,workspace_timezone:timeZone},isExpired:false,isRevoked:false,events:events.map(ev=>projectEventToTimeZone(ev,timeZone)),timeZone};
}
async function body(req,limit=16000) { let s=''; for await(const c of req) {s+=c;if(s.length>limit)fail(413,'요청이 너무 큽니다.');} try{return JSON.parse(s||'{}');}catch{fail(400,'잘못된 요청입니다.');} }
// Public customer share links (/s/:token). Returns false when the token is not a customer link,
// so the older per-user schedule shares keep handling it.
async function serveCustomerLink({req,res,url,token:linkToken,part}){
 const found=await loadCustomerLink({one,token:linkToken});
 if(!found)return false;
 const {link,status}=found;
 const lang=pickLanguage({query:url.searchParams.get('lang'),cookie:req.headers.cookie||'',acceptLanguage:req.headers['accept-language']||''});
 const head=req.method==='HEAD';
 res.setHeader('X-Robots-Tag','noindex, nofollow');
 res.setHeader('Content-Security-Policy',shareLinkCsp(status==='active'?link:null));
 if(status!=='active'){
  if(part===''){res.writeHead(410,{'Content-Type':'text/html; charset=utf-8'});res.end(head?undefined:renderCustomerShareGone({status,lang,origin}));}
  else{res.writeHead(410,{'Content-Type':'text/plain; charset=utf-8'});res.end(head?undefined:'Gone');}
  return true;
 }
 const tz=normalizeTimeZone(link.workspace_timezone,DEFAULT_TIMEZONE);
 const today=todayIn(tz);
 if(part==='calendar.ics'){
  const events=await loadIcsEvents({all,link,today,timeZone:tz});
  const name=link.workspace_kind==='team'?`${link.workspace_name} · ${link.label}`:link.label;
  res.writeHead(200,{'Content-Type':'text/calendar; charset=utf-8','Cache-Control':'private, max-age=300','Content-Disposition':'inline; filename="schedule.ics"'});
  res.end(head?undefined:formatIcsCalendar({name,events,timeZone:tz}));
  return true;
 }
 if(part==='logo'){
  const logo=link.workspace_kind==='team'?await one('SELECT logo_data,logo_type FROM workspaces WHERE id=$1',link.workspace_id):null;
  if(!logo?.logo_data){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end(head?undefined:'Not found');return true;}
  res.writeHead(200,{'Content-Type':logo.logo_type,'Cache-Control':'public, max-age=86400','Content-Security-Policy':"default-src 'none'; sandbox",'Content-Disposition':'inline'});
  res.end(head?undefined:logo.logo_data);
  return true;
 }
 if(part==='stream'){
  if(head){res.writeHead(200,{'Content-Type':'text/event-stream'});res.end();return true;}
  const streamId=shareStreams.add({linkId:link.id,calendarId:link.calendar_id,res});
  if(!streamId){res.writeHead(429,{'Content-Type':'text/plain; charset=utf-8','Retry-After':'60'});res.end('Too many viewers');return true;}
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});
  res.write('retry: 10000\n\n');
  let checking=false,ticks=0;
  const close=()=>{clearInterval(timer);shareStreams.remove(streamId);};
  const timer=setInterval(async()=>{
   if(checking)return;
   if(++ticks%3){try{res.write(': heartbeat\n\n');}catch{}return;}
   checking=true;
   try{const again=await loadCustomerLink({one,token:linkToken});if(!again||again.status!=='active'){res.write('event: gone\ndata: {}\n\n');close();res.end();return;}res.write(': heartbeat\n\n');}
   catch{close();res.end();}finally{checking=false;}
  },20000);
  timer.unref?.();
  res.on('close',close);req.on('close',close);
  return true;
 }
 const requested=url.searchParams.get('m');
 const window=monthWindow(link,requested,today);
 const [events,assigneeNames]=await Promise.all([loadLinkEvents({all,link,from:window.from,toExclusive:window.toExclusive,timeZone:tz}),loadAssigneeNames({all,link})]);
 if(part==='events'){
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
  res.end(head?undefined:renderEventsSection({link,events,assigneeNames,window,lang,timeZone:tz}));
  return true;
 }
 if(!head)recordLinkView({run,linkId:link.id}).catch(e=>console.warn('Share link view count failed:',e.message));
 const langParam=['en','ko','ja'].includes(url.searchParams.get('lang'))?url.searchParams.get('lang'):'';
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Vary':'Cookie, Accept-Language'});
 res.end(head?undefined:renderCustomerSharePage({link,events,assigneeNames,window,lang,origin,langParam,explicitMonth:Boolean(requested)||window.month!==today.slice(0,7),timeZone:tz,today}));
 return true;
}
const validText = (v,max=100) => typeof v==='string' && v.trim().length>0 && v.length<=max;
// MCP tools call this same handler in-process as the token's owner. A Symbol key cannot come from an HTTP client.
const INTERNAL_USER=Symbol('internal user');
const internalApi=createInternalApi({handle:(req,res)=>handleRequest(req,res),userKey:INTERNAL_USER,origin});
// Tests replace fetchMetadata so they never reach the network.
export const oauthOptions={};
async function handleRequest(req,res){
 const url=new URL(req.url,origin), p=url.pathname;
 const cookies=Object.fromEntries((req.headers.cookie||'').split(';').map(s=>s.trim().split('=')));
 const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
 const redirect=to=>{res.writeHead(302,{Location:to});res.end();};
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cache-Control','no-store');
 const analyticsHost=process.env.ANALYTICS_ENDPOINT?(()=>{try{return new URL(process.env.ANALYTICS_ENDPOINT).origin;}catch{return '';}})():'';
 res.setHeader('Content-Security-Policy',`default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' https://static.cloudflareinsights.com; connect-src 'self' ${analyticsHost?analyticsHost+' ':''}https://api.open-meteo.com https://geocoding-api.open-meteo.com; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`);
 try{
 // Authenticated by bearer token, never by cookies, so it sits before the same-origin check.
 if(p==='/mcp')return await handleMcp({req,res,origin,one,all,run,body,apiFor:internalApi});
 if((p.startsWith('/oauth/')||p.startsWith('/.well-known/oauth-'))&&await handleOAuthClient({req,res,path:p,origin,one,run,transaction}))return;
 if(!['GET','HEAD'].includes(req.method) && req.headers.origin!==origin) fail(403,'허용되지 않은 요청 출처입니다.');
 if (p.startsWith('/api/') || p.startsWith('/auth/')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
 if(p==='/api/health'){
  if(!['GET','HEAD'].includes(req.method)){res.setHeader('Allow','GET, HEAD');return json({error:'Method not allowed'},405);}
  if(req.method==='HEAD'){res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});return res.end();}
  return json({status:'ok'});
 }
 if(p==='/api/weather'&&req.method==='GET'){
  const lat=Number(url.searchParams.get('lat')??37.5665);
  const lon=Number(url.searchParams.get('lon')??126.9780);
  const rawTz=String(url.searchParams.get('timezone')||'').trim();
  const tz=rawTz==='auto'?'auto':normalizeTimeZone(rawTz,DEFAULT_TIMEZONE);
  if(!Number.isFinite(lat)||lat<-90||lat>90||!Number.isFinite(lon)||lon<-180||lon>180)fail(400,'위치 좌표를 확인해 주세요.');
  const cacheKey=`${lat.toFixed(3)},${lon.toFixed(3)},${tz}`;
  const cached=weatherForecastCache.get(cacheKey);
  if(cached&&cached.expires>Date.now())return json(cached.data);
  try{
   const upstream=await fetch(buildOpenMeteoForecastUrl({latitude:lat,longitude:lon,timezone:tz}),{signal:AbortSignal.timeout(8000)});
   if(!upstream.ok)fail(502,'날씨 정보를 불러오지 못했습니다.');
   const raw=await upstream.json();
   const data={daily:raw.daily||{},hourly:raw.hourly||{},latitude:raw.latitude??lat,longitude:raw.longitude??lon,timezone:raw.timezone||tz};
   if(weatherForecastCache.size>=200)weatherForecastCache.delete(weatherForecastCache.keys().next().value);
   weatherForecastCache.set(cacheKey,{expires:Date.now()+30*60_000,data});
   return json(data);
  }catch(err){
   if(err.status)throw err;
   fail(502,'날씨 정보를 불러오지 못했습니다.');
  }
 }
 if(p==='/api/weather/locations'&&req.method==='GET'){
  const q=String(url.searchParams.get('q')||'').trim();
  const lang=url.searchParams.get('lang')==='en'?'en':'ko';
  if(!validText(q,80))fail(400,'검색할 지역 이름을 입력해 주세요.');
  const qLower=q.toLowerCase();
  const localMatches=WEATHER_PRESET_LOCATIONS.filter(loc=>loc.name.toLowerCase().includes(qLower)||loc.nameEn.toLowerCase().includes(qLower)||(loc.admin1&&loc.admin1.toLowerCase().includes(qLower))).slice(0,5);
  const cacheKey=`${lang}:${qLower}`;
  const cached=weatherLocationCache.get(cacheKey);
  if(cached&&cached.expires>Date.now())return json({results:cached.results});
  try{
   const upstream=await fetch(buildOpenMeteoGeocodingUrl(q,lang),{signal:AbortSignal.timeout(8000)});
   let remoteResults=[];
   if(upstream.ok){
    const raw=await upstream.json();
    remoteResults=(raw.results||[]).map(item=>({
     id:`geo:${item.id||`${Number(item.latitude).toFixed(4)},${Number(item.longitude).toFixed(4)}`}`,
     name:String(item.name||'').trim(),
     nameEn:String(item.name||'').trim(),
     admin1:String(item.admin1||'').trim(),
     country:String(item.country||'').trim(),
     latitude:Number(Number(item.latitude).toFixed(4)),
     longitude:Number(Number(item.longitude).toFixed(4)),
     timezone:String(item.timezone||'Asia/Seoul')
    })).filter(item=>item.name&&Number.isFinite(item.latitude)&&Number.isFinite(item.longitude));
   }
   const merged=[...localMatches];
   for(const r of remoteResults){
    if(!merged.some(m=>Math.abs(m.latitude-r.latitude)<0.05&&Math.abs(m.longitude-r.longitude)<0.05))merged.push(r);
   }
   const results=merged.slice(0,8);
   if(weatherLocationCache.size>=200)weatherLocationCache.delete(weatherLocationCache.keys().next().value);
   weatherLocationCache.set(cacheKey,{expires:Date.now()+60*60_000,results});
   return json({results});
  }catch{
   return json({results:localMatches});
  }
 }
 const icalFeedRoute = p.match(/^\/ical\/([a-zA-Z0-9_-]+)\.ics$/);
 if (icalFeedRoute && ['GET', 'HEAD'].includes(req.method)) {
  const feedData = await loadCalendarEventsByFeedToken({ one, all, token: icalFeedRoute[1] });
  if (!feedData) {
   res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
   return res.end(req.method === 'HEAD' ? undefined : '구독 캘린더를 찾을 수 없습니다.');
  }
  const icsBody = formatIcsCalendar({ name: feedData.calendarName || '모아 캘린더', events: feedData.events, timeZone: feedData.timeZone });
  res.writeHead(200, {
   'Content-Type': 'text/calendar; charset=utf-8',
   'Cache-Control': 'private, max-age=300',
   'X-Robots-Tag': 'noindex, nofollow'
  });
  return res.end(req.method === 'HEAD' ? undefined : icsBody);
 }
 const customerRoute = p.match(/^\/(?:s|share)\/([a-zA-Z0-9_-]{16,64})(?:\/(calendar\.ics|events|stream|logo))?$/);
 if (customerRoute && ['GET', 'HEAD'].includes(req.method)) {
  const handled = await serveCustomerLink({ req, res, url, token: customerRoute[1], part: customerRoute[2] || '' });
  if (handled) return;
 }
 const shareIcsRoute = p.match(/^\/(?:s|share)\/([a-zA-Z0-9_-]+)\/calendar\.ics$/);
 if (shareIcsRoute && ['GET', 'HEAD'].includes(req.method)) {
  const shareToken = shareIcsRoute[1];
  const { share, isExpired, isRevoked, events, timeZone } = await loadShareWithEvents(shareToken);
  if (!share) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : '공유 일정을 찾을 수 없습니다.');
  }
  if (isExpired || isRevoked) {
    res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : '공유 기간이 만료되었거나 중단된 일정입니다.');
  }
  const singleEventId = url.searchParams.get('event')?.trim();
  const targetEvents = singleEventId ? events.filter(ev => ev.id === singleEventId) : events;
  if (singleEventId && targetEvents.length === 0) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end(req.method === 'HEAD' ? undefined : '일정을 찾을 수 없습니다.');
  }
  const icsBody = formatIcsCalendar({ name: share.title || '모아 캘린더', events: targetEvents, timeZone });
  res.writeHead(200, {
    'Content-Type': 'text/calendar; charset=utf-8',
    'Content-Disposition': 'attachment; filename="moa-schedule.ics"',
    'X-Robots-Tag': 'noindex, nofollow'
  });
  return res.end(req.method === 'HEAD' ? undefined : icsBody);
 }
 const shareViewRoute = p.match(/^\/(?:s|share)\/([a-zA-Z0-9_-]+)$/);
 if (shareViewRoute && ['GET', 'HEAD'].includes(req.method)) {
  const shareToken = shareViewRoute[1];
  const { share, isExpired, isRevoked, events, timeZone } = await loadShareWithEvents(shareToken);

  if (!share) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.statusCode = 404;
    return res.end(req.method === 'HEAD' ? undefined : renderSharedScheduleHtml({
      share: { title: '일정을 찾을 수 없습니다' },
      isRevoked: true,
      origin
    }));
  }

  const cookieHeader = req.headers.cookie || '';
  const cookieMatch = cookieHeader.match(/moa_svid=([0-9a-fA-F-]{36})/);
  let visitorSessionId = cookieMatch ? cookieMatch[1] : null;
  if (!visitorSessionId) {
    visitorSessionId = randomUUID();
  }
  res.setHeader('Set-Cookie', `moa_svid=${visitorSessionId}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);

  if (!isExpired && !isRevoked) {
    const ua = req.headers['user-agent'] || '';
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '';
    const referer = req.headers['referer'] || '';
    const deviceInfo = parseEnvironment(ua);

    let loggedUserId = null;
    const sessCookie = cookieHeader.match(/session=([a-zA-Z0-9_-]+)/)?.[1];
    if (sessCookie) {
      const logged = await one('SELECT user_id FROM sessions WHERE token=$1 AND expires>$2', hash(sessCookie), Date.now());
      if (logged) loggedUserId = logged.user_id;
    }

    try {
      await transaction(async client => {
        const existing = (await client.query(
          'SELECT id FROM schedule_share_visitors WHERE share_id=$1 AND visitor_session_id=$2 FOR UPDATE',
          [share.id, visitorSessionId]
        )).rows[0];

        let visitorRowId;
        if (existing) {
          visitorRowId = existing.id;
          await client.query(
            'UPDATE schedule_share_visitors SET view_count=view_count+1, last_seen_at=now(), ip=$1, user_agent=$2, device_info=$3, user_id=COALESCE(user_id, $4) WHERE id=$5',
            [ip, ua, deviceInfo, loggedUserId, visitorRowId]
          );
        } else {
          visitorRowId = randomUUID();
          await client.query(
            'INSERT INTO schedule_share_visitors (id, share_id, visitor_session_id, user_id, ip, user_agent, device_info, view_count, first_seen_at, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6,$7,1,now(),now())',
            [visitorRowId, share.id, visitorSessionId, loggedUserId, ip, ua, deviceInfo]
          );
        }

        await client.query(
          'INSERT INTO schedule_share_views (id, share_id, visitor_id, ip, user_agent, referer, viewed_at) VALUES ($1,$2,$3,$4,$5,$6,now())',
          [randomUUID(), share.id, visitorRowId, ip, ua, referer]
        );
      });
    } catch (err) {
      console.warn('Failed to record share visitor log:', err.message);
    }
  }

  if (isExpired || isRevoked) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.statusCode = 410;
    return res.end(req.method === 'HEAD' ? undefined : renderSharedScheduleHtml({ share, isExpired, isRevoked, origin }));
  }

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.end(req.method === 'HEAD' ? undefined : renderSharedScheduleHtml({ share, events, origin, timeZone }));
 }
 const pollVoteRoute = p.match(/^\/poll\/([a-zA-Z0-9_-]+)\/vote$/);
 if (pollVoteRoute && req.method === 'POST') {
  const pollToken = pollVoteRoute[1];
  const poll = await one('SELECT * FROM schedule_polls WHERE token=$1', pollToken);
  if (!poll) fail(404, '투표를 찾을 수 없습니다.');
  const isExpired = Boolean(poll.expires_at && new Date(poll.expires_at) < new Date());
  if (isExpired || poll.status !== 'OPEN') fail(410, '이미 마감된 투표입니다.');
  const options = await all('SELECT id FROM schedule_poll_options WHERE poll_id=$1', poll.id);
  const validOptionIds = new Set(options.map(o => o.id));
  let rawBody = '';
  for await (const chunk of req) { rawBody += chunk; if (rawBody.length > 16000) fail(413, '요청이 너무 큽니다.'); }
  const isJson = String(req.headers['content-type'] || '').includes('application/json');
  let voterName = '', voteEntries = [];
  if (isJson) {
   let parsed = {};
   try { parsed = JSON.parse(rawBody || '{}'); } catch { fail(400, '잘못된 요청입니다.'); }
   voterName = typeof parsed.voter_name === 'string' ? parsed.voter_name.trim() : '';
   if (Array.isArray(parsed.votes)) {
    voteEntries = parsed.votes.map(v => ({ option_id: String(v.option_id || ''), availability: String(v.availability || '') }));
   }
  } else {
   const params = new URLSearchParams(rawBody);
   voterName = (params.get('voter_name') || '').trim();
   for (const [k, v] of params.entries()) {
    if (k.startsWith('opt_')) voteEntries.push({ option_id: k.slice(4), availability: v });
   }
  }
  if (!validText(voterName, 40) || /[\x00-\x1f\x7f]/.test(voterName)) fail(400, '이름을 1~40자로 입력해 주세요.');
  const cookieHeader = req.headers.cookie || '';
  let voterKey = cookieHeader.match(/moa_pvid=([0-9a-fA-F-]{36})/)?.[1] || randomUUID();
  let loggedUserId = null;
  const sessCookie = cookieHeader.match(/session=([a-zA-Z0-9_-]+)/)?.[1];
  if (sessCookie) {
   const logged = await one('SELECT user_id FROM sessions WHERE token=$1 AND expires>$2', hash(sessCookie), Date.now());
   if (logged) loggedUserId = logged.user_id;
  }
  await transaction(async client => {
   await client.query('DELETE FROM schedule_poll_votes WHERE poll_id=$1 AND voter_key=$2', [poll.id, voterKey]);
   for (const entry of voteEntries) {
    if (!validOptionIds.has(entry.option_id)) continue;
    if (!['yes', 'maybe'].includes(entry.availability)) continue;
    await client.query(
     'INSERT INTO schedule_poll_votes(id, poll_id, option_id, voter_key, voter_name, user_id, availability) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(option_id, voter_key) DO UPDATE SET voter_name=excluded.voter_name, availability=excluded.availability',
     [randomUUID(), poll.id, entry.option_id, voterKey, voterName, loggedUserId, entry.availability]
    );
   }
  });
  res.setHeader('Set-Cookie', `moa_pvid=${voterKey}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`);
  if (isJson) return json({ ok: true });
  return redirect(`/poll/${encodeURIComponent(pollToken)}?voted=1`);
 }
 const pollViewRoute = p.match(/^\/poll\/([a-zA-Z0-9_-]+)$/);
 if (pollViewRoute && ['GET', 'HEAD'].includes(req.method)) {
  const pollToken = pollViewRoute[1];
  const poll = await one(`
   SELECT p.*, u.name AS creator_name
   FROM schedule_polls p
   JOIN users u ON u.id = p.creator_id
   WHERE p.token = $1
  `, pollToken);
  if (!poll) {
   res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
   return res.end(req.method === 'HEAD' ? undefined : '약속 투표를 찾을 수 없습니다.');
  }
  const options = await all('SELECT * FROM schedule_poll_options WHERE poll_id=$1 ORDER BY start_time ASC', poll.id);
  const votes = await all('SELECT * FROM schedule_poll_votes WHERE poll_id=$1 ORDER BY created_at ASC', poll.id);
  const cookieHeader = req.headers.cookie || '';
  const voterKey = cookieHeader.match(/moa_pvid=([0-9a-fA-F-]{36})/)?.[1] || '';
  const isExpired = Boolean(poll.expires_at && new Date(poll.expires_at) < new Date());
  const votedSuccess = url.searchParams.get('voted') === '1';
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.end(req.method === 'HEAD' ? undefined : renderPollPageHtml({ poll, options, votes, voterKey, origin, isExpired, votedSuccess }));
 }
 const invitePageMatch = p.match(/^\/invite\/([a-zA-Z0-9_-]+)\/?$/);
 if (invitePageMatch && ['GET', 'HEAD'].includes(req.method)) {
  let inviteMeta = null;
  try {
    const inv = await one(`
      SELECT c.name AS calendar_name, u.name AS owner_name, i.role
      FROM invites i
      JOIN calendars c ON c.id = i.calendar_id
      JOIN users u ON u.id = c.owner
      WHERE i.token = $1 AND i.expires > $2 AND c.status = 'ACTIVE'
    `, hash(invitePageMatch[1]), Date.now());
    if (inv) {
      const owner = inv.owner_name || '사용자';
      const calName = inv.calendar_name || '공유 캘린더';
      inviteMeta = {
        title: `${owner}님이 '${calName}' 캘린더에 초대했어요 · 모아 캘린더`,
        description: `링크 하나로 '${calName}' 공유 캘린더에 바로 참여하고 일정을 실시간으로 함께 관리해 보세요.`,
        pageUrl: `${origin}/invite/${invitePageMatch[1]}`
      };
    }
  } catch {}
  if (servePublicPage(req, res, p, origin, inviteMeta)) return;
 }
 if (p!=='/oauth/authorize' && servePublicPage(req, res, p, origin)) return;
 const user=req[INTERNAL_USER]||(cookies.session?await one('SELECT users.*,sessions.expires,sessions.last_used_at AS session_last_used_at FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=$1 AND expires>$2',hash(cookies.session),Date.now()):null);
 if(user?.status==='SUSPENDED') fail(403,'이용이 정지된 계정입니다.');
 if(user&&cookies.session&&p.startsWith('/api/'))await renewSession(req,res,cookies.session,user);
 if(p==='/oauth/authorize')return await handleOAuthConsent({req,res,url,origin,user,one,transaction,options:oauthOptions,providers:{google:Boolean(providers.google.id&&providers.google.secret),kakao:Boolean(providers.kakao.id)},language:pickLanguage({query:'',cookie:req.headers.cookie||'',acceptLanguage:req.headers['accept-language']||''})});
 if(p==='/api/analytics/event'&&req.method==='POST'){
  const b=await body(req);
  const eventName=typeof b.event==='string'?b.event.trim():'';
  if(!FUNNEL_EVENTS.has(eventName))fail(400,'지원하지 않는 이벤트입니다.');
  const source=typeof b.source==='string'?b.source.trim().replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40):'';
  const visitorId=typeof b.visitorId==='string'?b.visitorId.trim().slice(0,100):'';
  const sessionId=typeof b.sessionId==='string'?b.sessionId.trim().slice(0,100):'';
  const screenWidth=Number.isFinite(Number(b.screenWidth))?Number(b.screenWidth):undefined;
  const endpoint=resolveAnalyticsEndpoint();
  let forwarded=false;
  if(endpoint){
   try{
    const eventPath=`/_event/${eventName}${source?`?source=${encodeURIComponent(source)}`:''}`;
    const upstream=await fetch(endpoint,{
     method:'POST',
     headers:{
      'Content-Type':'application/json',
      'Origin':origin,
      ...(req.headers['user-agent']?{'User-Agent':String(req.headers['user-agent']).slice(0,500)}:{}),
      ...(req.headers['x-forwarded-for']?{'X-Forwarded-For':String(req.headers['x-forwarded-for'])}:{})
     },
     body:JSON.stringify({
      siteId:'moa-calendar',
      path:eventPath,
      referrer:typeof b.referrer==='string'?b.referrer.slice(0,500):null,
      ...(screenWidth!==undefined?{screenWidth}:{}),
      ...(visitorId?{visitorId}:{}),
      ...(sessionId?{sessionId}:{})
     }),
     signal:AbortSignal.timeout(5000)
    });
    forwarded=upstream.ok;
   }catch{}
  }
  return json({ok:true,event:eventName,forwarded});
 }
 if(p==='/api/feedback'&&req.method==='POST'){
  const b=await body(req);
  const category=['feature','bug','other'].includes(b.category)?b.category:'feature';
  const rawMessage=typeof b.message==='string'?b.message.trim():'';
  if(!rawMessage)fail(400,'피드백 내용을 입력해 주세요.');
  if(rawMessage.length>1900)fail(400,'피드백은 최대 1,900자까지 작성할 수 있습니다.');
  const contact=typeof b.contact==='string'?b.contact.trim():'';
  if(contact.length>120||/[\x00-\x1f\x7f]/.test(contact))fail(400,'연락처 형식을 확인해 주세요.');
  const pagePath=typeof b.page==='string'?b.page.trim().slice(0,120):'';
  const clientType=typeof b.client==='string'?b.client.trim().slice(0,40):'web';
  const categoryLabels={feature:'기능 개선',bug:'버그 제보',other:'기타 의견'};
  const lines=[`[${categoryLabels[category]}]`,rawMessage];
  if(contact)lines.push('',`연락처: ${contact}`);
  if(pagePath)lines.push(`화면: ${pagePath}`);
  const formattedMessage=lines.join('\n').slice(0,2000);
  const userId=user?(user.name?`${user.name} (${user.id})`:user.id).slice(0,120):null;
  const forwardedFor=String(req.headers['x-forwarded-for']||req.socket?.remoteAddress||'').trim();
  const userAgent=String(req.headers['user-agent']||'').slice(0,500);
  const payload={
   app:'MoaCalendar',
   userId,
   deviceId:clientType,
   deviceModel:clientType,
   appVersion:'web',
   message:formattedMessage
  };
  try{
   const upstream=await fetch(resolveFeedbackEndpoint(),{
    method:'POST',
    headers:{
     'Content-Type':'application/json',
     ...(forwardedFor?{'X-Forwarded-For':forwardedFor}:{}),
     ...(userAgent?{'User-Agent':userAgent}:{})
    },
    body:JSON.stringify(payload),
    signal:AbortSignal.timeout(10000)
   });
   const data=await upstream.json().catch(()=>({}));
   if(!upstream.ok){
    if(upstream.status===429)fail(429,data.error||'요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.');
    if(upstream.status===400)fail(400,data.error||'피드백 내용을 확인해 주세요.');
    fail(502,'피드백을 접수하지 못했습니다. 잠시 후 다시 시도해 주세요.');
   }
   return json({ok:true,id:data.id||null,message:'피드백이 성공적으로 접수되었습니다.'});
  }catch(err){
   if(err.status)throw err;
   fail(502,'피드백을 접수하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
 }
 if(p==='/api/me'&&req.method==='GET'){
  let linked = [];
  let hasGoogleCalendar = false;
  let hasICloudCalendar = false;
  if(user){
   linked = await getLinkedAccounts(user.id);
   const gToken = await one("SELECT access_token,refresh_token,token_scope,token_expires FROM user_accounts WHERE user_id=$1 AND provider='google'", user.id);
   hasGoogleCalendar = Boolean(gToken && hasCalendarScope(gToken.token_scope) && (gToken.refresh_token || (gToken.access_token && Number(gToken.token_expires)>Date.now())));
   const icloudConn = await one("SELECT id, connection_status FROM calendar_connections WHERE user_id=$1 AND provider='icloud'", user.id).catch(()=>null);
   hasICloudCalendar = Boolean(icloudConn && icloudConn.connection_status === 'connected');
  }
  return json({user:user?{id:user.id,accountKey:hash('moa-account:'+user.id).slice(0,32),name:user.name,timezone:user.timezone||null,viewMode:user.view_mode===undefined?'calendar':user.view_mode,linked,hasGoogleCalendar,hasICloudCalendar}:null,demo,providers:Object.fromEntries(Object.entries(providers).map(([k,v])=>[k,Boolean(v.id&&(k==='kakao'||v.secret))]))});
 }
 if(p==='/api/me'&&req.method==='PATCH'){
 if(!user)fail(401,'로그인이 필요합니다.');const b=await body(req);
 if(b.timezone!==undefined&&b.name===undefined&&b.viewMode===undefined){
  const nextTz=(b.timezone===null||b.timezone==='')?null:b.timezone;
  if(nextTz!==null&&!isValidTimeZone(nextTz))fail(400,'올바른 시간대를 선택해 주세요.');
  await run('UPDATE users SET timezone=$1,updated_at=now() WHERE id=$2',nextTz,user.id);
  for(const c of clients.values())if(c.user.id===user.id){c.user={...c.user,timezone:nextTz};c.res.write('event: profile\ndata: {}\n\n');}
  return json({user:{id:user.id,timezone:nextTz}});
 }
 if(b.viewMode!==undefined&&b.name===undefined&&b.timezone===undefined){
  if(!['calendar','todo'].includes(b.viewMode))fail(400,'보기 모드를 확인해 주세요.');
  await run('UPDATE users SET view_mode=$1,updated_at=now() WHERE id=$2',b.viewMode,user.id);
  return json({user:{id:user.id,viewMode:b.viewMode}});
 }
 const name=typeof b.name==='string'?b.name.trim():'';
 if(!validText(name,100)||/[\x00-\x1f\x7f]/.test(name))fail(400,'이름은 1~100자로 입력해 주세요.');
 let nextTz=user.timezone||null;
 if(b.timezone!==undefined){
  nextTz=(b.timezone===null||b.timezone==='')?null:b.timezone;
  if(nextTz!==null&&!isValidTimeZone(nextTz))fail(400,'올바른 시간대를 선택해 주세요.');
  await run('UPDATE users SET name=$1,timezone=$2,updated_at=now() WHERE id=$3',name,nextTz,user.id);
 }else{
  await run('UPDATE users SET name=$1,updated_at=now() WHERE id=$2',name,user.id);
 }
 const affected=await all('SELECT calendar_id FROM members WHERE user_id=$1',user.id);
 for(const c of clients.values())if(c.user.id===user.id){c.user={...c.user,name,timezone:nextTz};c.res.write('event: profile\ndata: {}\n\n');}
 for(const c of affected){broadcast(c.calendar_id,'presence');broadcast(c.calendar_id,'members');}
 return json({user:{id:user.id,name,timezone:nextTz}});
 }
 if(p==='/api/me'&&req.method==='DELETE'){
  if(!user)fail(401,'로그인이 필요합니다.');
  await deleteUserAccount({transaction,clients,broadcast,userId:user.id});
  res.setHeader('Set-Cookie',cookie('session','',0));
  return json({ok:true});
 }
 if(p==='/auth/email/forgot'&&req.method==='POST'){
  const b=await body(req), email=normalizeEmail(b.email);
  if(!validEmail(email))fail(400,'올바른 이메일 주소를 입력해 주세요.');
  if(!attempt({resetEmail:email,resetAddress:clientAddress(req)}))fail(429,'요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.');
  await requestPasswordReset({one,run,hash,origin,email});
  return json({ok:true,message:'가입된 이메일이라면 비밀번호 재설정 안내를 보냈습니다.'});
 }
 if(p==='/auth/email/reset'&&req.method==='POST'){
  const b=await body(req);
  const resetToken=typeof b.token==='string'?b.token.trim():'';
  const password=typeof b.password==='string'?b.password:'';
  if(!resetToken)fail(400,'재설정 토큰이 필요합니다.');
  if(password.length<12||password.length>128)fail(400,'비밀번호는 12~128자로 입력해 주세요.');
  await completePasswordReset({transaction,hash,hashPassword,token:resetToken,password});
  res.setHeader('Set-Cookie',cookie('session','',0));
  return json({ok:true,message:'비밀번호가 변경되었습니다. 새 비밀번호로 로그인해 주세요.'});
 }
 if(p==='/auth/email/register'&&req.method==='POST'){
  const b=await body(req),email=normalizeEmail(b.email),password=b.password,name=typeof b.name==='string'?b.name.trim():'';
  if(!validEmail(email))fail(400,'올바른 이메일 주소를 입력해 주세요.');
  if(typeof password!=='string'||password.length<12||password.length>128)fail(400,'비밀번호는 12~128자로 입력해 주세요.');
  if(b.acceptedTerms!==true)fail(400,'서비스 이용약관에 동의해 주세요.');
  if(!validText(name,100)||/[\x00-\x1f\x7f]/.test(name))fail(400,'이름은 1~100자로 입력해 주세요.');
  if(!attempt({registerAddress:clientAddress(req)}))fail(429,'요청이 너무 빠릅니다. 잠시 후 다시 시도해 주세요.');
  const passwordHash=await hashPassword(password),id=`email:${randomUUID()}`;
  try{await transaction(async client=>{await client.query('INSERT INTO users(id,name) VALUES($1,$2)',[id,name]);await client.query('INSERT INTO local_accounts(user_id,email,password_hash,terms_accepted_at) VALUES($1,$2,$3,now())',[id,email,passwordHash]);await ensureDefaultCalendar(client,id);});}
  catch(error){if(error.code==='23505')fail(409,'이미 가입된 이메일입니다.');throw error;}
  await signIn(req,res,id,name);return json({ok:true,isNewUser:true},201);
 }
 if(p==='/auth/email/login'&&req.method==='POST'){
  const b=await body(req),email=normalizeEmail(b.email),password=typeof b.password==='string'?b.password:'';
  if(!validEmail(email)||!password||password.length>128)fail(400,'이메일 또는 비밀번호를 확인해 주세요.');
  const address=clientAddress(req),tried=attempt({loginPair:`${email} ${address}`,loginAddress:address,loginEmail:email});
  if(!tried)fail(429,'로그인 시도가 많습니다. 15분 후 다시 시도해 주세요.');
  const account=await one('SELECT a.user_id,a.password_hash,u.name,u.status FROM local_accounts a JOIN users u ON u.id=a.user_id WHERE a.email=$1',email);
  const accepted=account&&await verifyPassword(password,account.password_hash);
  if(!accepted)fail(401,'이메일 또는 비밀번호를 확인해 주세요.');
  tried.forgive();
  if(account.status!=='ACTIVE')fail(403,'이용이 정지된 계정입니다.');
  await signIn(req,res,account.user_id,account.name);return json({ok:true});
 }
 if(p==='/auth/demo' && req.method==='POST' && demo){const b=await body(req);await signIn(req,res,`demo:${randomUUID()}`,validText(b.name,30)?b.name:'체험 사용자');return json({ok:true});}
 if(p==='/auth/logout' && req.method==='POST'){if(cookies.session){await run('DELETE FROM sessions WHERE token=$1',hash(cookies.session));for(const [id,c] of clients)if(c.session===hash(cookies.session)){clients.delete(id);c.res.end();broadcast(c.calendar,'presence');}}res.setHeader('Set-Cookie',cookie('session','',0));return json({ok:true});}
 const auth=p.match(/^\/auth\/(google|kakao)(\/callback)?$/);
 if(auth){
 const provider=auth[1],cfg=providers[provider];if(!cfg.id || (provider==='google'&&!cfg.secret))fail(503,'소셜 로그인 키가 아직 설정되지 않았습니다.');
 const callback=`${origin}/auth/${provider}/callback`;
 if(!auth[2]){
  const state=token(),verifier=token();
  const next=safeReturnPath(url.searchParams.get('next'),origin);
  const isLink=url.searchParams.get('link')==='true'&&Boolean(user);
  await run('DELETE FROM oauth WHERE expires<$1',Date.now());
  await run('INSERT INTO oauth(state,provider,verifier,next,expires,linked_user_id,google_generation) VALUES($1,$2,$3,$4,$5,$6,$7)',hash(state),provider,verifier,next,Date.now()+600000,isLink?user.id:null,isLink?user.google_calendar_generation:null);
  res.setHeader('Set-Cookie',cookie('oauth_state',state,600));
  const target=new URL(cfg.auth);
  const reqScope = (provider==='google' && isLink)?cfg.calendarScope:cfg.scope;
  target.search=new URLSearchParams({client_id:cfg.id,redirect_uri:callback,response_type:'code',scope:reqScope,state,...(provider==='google'?{code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',...(isLink?{access_type:'offline',prompt:'consent'}:{})}:{})});
  return redirect(target.href);
 }
 const state=url.searchParams.get('state');
 if(!state || cookies.oauth_state!==state){
  console.warn('OAUTH_STATE_MISMATCH:',{receivedState:Boolean(state),hasCookie:Boolean(cookies.oauth_state),match:cookies.oauth_state===state});
  return redirect('/?error=state_mismatch');
 }
 const record=await one('SELECT * FROM oauth WHERE state=$1 AND provider=$2 AND expires>$3',hash(state),provider,Date.now());
 if(!record||record.next.startsWith('link:'))return redirect('/?error=oauth_expired');
 const consumed=await run('DELETE FROM oauth WHERE state=$1',hash(state));
 if(!consumed.rowCount)return redirect('/?error=oauth_consumed');
 res.setHeader('Set-Cookie',cookie('oauth_state','',0));
 if(!url.searchParams.get('code'))return redirect('/?error=login');
 const tokenRes=await fetch(cfg.token,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code:url.searchParams.get('code'),client_id:cfg.id,redirect_uri:callback,...(cfg.secret?{client_secret:cfg.secret}:{}),...(provider==='google'?{code_verifier:record.verifier}:{})}),signal:AbortSignal.timeout(10000)});
 const tokens=await tokenRes.json();
 if(!tokenRes.ok||!tokens.access_token){
  console.error('OAUTH_TOKEN_ERROR:',tokenRes.status);
  fail(502,'로그인 인증에 실패했습니다.');
 }
 const infoRes=await fetch(cfg.info,{headers:{Authorization:`Bearer ${tokens.access_token}`},signal:AbortSignal.timeout(10000)});
 const info=await infoRes.json();
 const id=provider==='google'?info.sub:info.id;
 if(!infoRes.ok||!id){
  console.error('OAUTH_INFO_ERROR:',infoRes.status);
  fail(502,'프로필을 불러올 수 없습니다.');
 }
 const returnUrl=safeReturnPath(record.next,origin);
 const withResult=(key,value)=>{const result=new URL(returnUrl,origin);result.searchParams.set(key,value);return result.pathname+result.search;};
 if(record.linked_user_id){
  if(!user||user.id!==record.linked_user_id)return redirect(withResult('error','link_session_changed'));
  if(provider==='google'&&!hasCalendarScope(tokens.scope||''))return redirect(withResult('error','calendar_permission_denied'));
  const result=await transaction(async client=>{
   const account=(await client.query('SELECT status,google_calendar_generation FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
   if(account?.status!=='ACTIVE'||(provider==='google'&&account.google_calendar_generation!==record.google_generation))return 'link_session_changed';
   const existingOther=(await client.query('SELECT user_id FROM user_accounts WHERE provider=$1 AND provider_id=$2',[provider,String(id)])).rows[0];
   if(existingOther&&existingOther.user_id!==user.id)return 'already_linked';
   const sameProvider=(await client.query('SELECT provider_id FROM user_accounts WHERE provider=$1 AND user_id=$2',[provider,user.id])).rows[0];
   if(sameProvider&&sameProvider.provider_id!==String(id))return 'google_account_mismatch';
   if(provider==='google'){
    await client.query(`INSERT INTO user_accounts(provider,provider_id,user_id,access_token,refresh_token,token_expires,token_scope)
     VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(provider,provider_id) DO UPDATE SET
     access_token=excluded.access_token,refresh_token=COALESCE(excluded.refresh_token,user_accounts.refresh_token),
     token_expires=excluded.token_expires,token_scope=excluded.token_scope,updated_at=now()`,
     [provider,String(id),user.id,encryptToken(tokens.access_token,user.id),encryptToken(tokens.refresh_token,user.id),Date.now()+Number(tokens.expires_in||3600)*1000,tokens.scope]);
   }else{
    await client.query('INSERT INTO user_accounts(provider,provider_id,user_id) VALUES($1,$2,$3) ON CONFLICT(provider,provider_id) DO NOTHING',[provider,String(id),user.id]);
   }
   return null;
  });
  return redirect(result?withResult('error',result):withResult('linked',provider));
 }
 const existingAcc = await one('SELECT user_id FROM user_accounts WHERE provider=$1 AND provider_id=$2', provider, String(id));
 let effectiveUserId = existingAcc?.user_id;
 let isNewUser = false;
 if(!effectiveUserId){
  effectiveUserId = `${provider}:${id}`;
  const displayName = provider==='google'?'구글 사용자':(info.kakao_account?.profile?.nickname||'카카오 사용자');
  await transaction(async client=>{
   const prev=(await client.query('SELECT id FROM users WHERE id=$1',[effectiveUserId])).rows[0];
   if(!prev)isNewUser=true;
   await client.query('INSERT INTO users(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET updated_at=now()',[effectiveUserId,displayName]);
   await client.query('INSERT INTO user_accounts(provider,provider_id,user_id) VALUES($1,$2,$3) ON CONFLICT(provider,provider_id) DO NOTHING',[provider,String(id),effectiveUserId]);
   if(isNewUser)await ensureDefaultCalendar(client,effectiveUserId);
  });
 }

 await signIn(req, res, effectiveUserId, provider==='google'?'구글 사용자':(info.kakao_account?.profile?.nickname||'카카오 사용자'));
 return redirect(isNewUser?withResult('welcome','1'):returnUrl);
 }
 if(p==='/api/push/vapid-public-key'&&req.method==='GET'){
  return json({publicKey:getVapidPublicKey()});
 }
 if(p.startsWith('/api/')){
 if(!user)fail(401,'로그인이 필요합니다.');
 const loginSession=p.match(/^\/api\/me\/sessions(?:\/([a-f0-9]{64}))?$/);
 if(loginSession){
  const currentToken=hash(cookies.session);
  if(req.method==='GET'&&!loginSession[1])return json(await listLoginSessions({all},{userId:user.id,currentToken}));
  if(req.method==='DELETE'){
   if(loginSession[1]===currentToken)fail(400,'현재 사용 중인 세션은 로그아웃으로 종료해 주세요.');
   const ended=loginSession[1]
    ?await revokeLoginSession({transaction},{userId:user.id,token:loginSession[1]})
    :await revokeOtherLoginSessions({transaction},{userId:user.id,currentToken});
   endSessionStreams(ended);
   return json({ok:true,ended:ended.length});
  }
  fail(405,'허용되지 않은 요청입니다.');
 }
 if(p==='/api/usage/clicks'&&req.method==='POST'){
  if(overLimit(`usage:${user.id}`,{max:20}))fail(429,'요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  await recordUsageClicks({run},await body(req));
  return json({ok:true});
 }
 const mcpToken=p.match(/^\/api\/me\/mcp-tokens(?:\/([\w-]+))?$/);
 if(mcpToken){
  if(req.method==='GET'&&!mcpToken[1])return json({url:`${origin}/mcp`,tokens:await listMcpTokens({all},user.id)});
  if(req.method==='POST'&&!mcpToken[1]){const b=await body(req);return json(await createMcpToken({transaction},{userId:user.id,name:b.name,canWrite:b.can_write}),201);}
  if(req.method==='DELETE'&&mcpToken[1]){await revokeMcpToken({run},{userId:user.id,id:mcpToken[1]});return json({ok:true});}
  fail(405,'허용되지 않은 요청입니다.');
 }
 if(p==='/api/push/subscribe'&&req.method==='POST'){
  const b=await body(req);
  await savePushSubscription({run},user.id,b.subscription,req.headers['user-agent'],hash(cookies.session));
  return json({ok:true});
 }
 if(p==='/api/push/link'&&req.method==='POST'){
  const b=await body(req);
  if(typeof b.endpoint!=='string'||!b.endpoint)fail(400,'유효한 푸시 구독 정보가 필요합니다.');
  return json(await linkPushSubscription({one,run},user.id,b.endpoint.slice(0,1000),hash(cookies.session)));
 }
 if(p==='/api/push/unsubscribe'&&req.method==='POST'){
  const b=await body(req);
  await deletePushSubscription({run},b.endpoint);
  return json({ok:true});
 }
 if(p==='/api/push/test'&&req.method==='POST'){
  const result=await sendPushToUser({all,run},user.id,{
   title:'모아 캘린더 알림 테스트',
   body:'푸시 알림이 정상적으로 작동하고 있어요!',
   tag:'test-push',
   url:'/'
  });
  return json({ok:true,sentCount:result.sentCount});
 }
 if(p==='/api/push/briefing'&&req.method==='GET'){
  const pref=await one('SELECT enabled, briefing_time, location_name, latitude, longitude FROM daily_briefing_preferences WHERE user_id=$1',user.id).catch(()=>null);
  return json(pref||{enabled:false,briefing_time:'08:00',location_name:'서울',latitude:37.5665,longitude:126.9780});
 }
 if(p==='/api/push/briefing'&&req.method==='PUT'){
  const b=await body(req);
  const enabled=Boolean(b.enabled);
  const briefingTime=typeof b.briefing_time==='string'&&/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(b.briefing_time.trim())?b.briefing_time.trim():'08:00';
  const locationName=(typeof b.location_name==='string'&&b.location_name.trim()?b.location_name.trim():'서울').slice(0,80);
  const lat=Number.isFinite(Number(b.latitude))?Number(b.latitude):37.5665;
  const lon=Number.isFinite(Number(b.longitude))?Number(b.longitude):126.9780;
  if(lat<-90||lat>90||lon<-180||lon>180)fail(400,'위치 좌표를 확인해 주세요.');
  await run(
   `INSERT INTO daily_briefing_preferences(user_id,enabled,briefing_time,location_name,latitude,longitude,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,now())
    ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled,briefing_time=excluded.briefing_time,location_name=excluded.location_name,latitude=excluded.latitude,longitude=excluded.longitude,updated_at=now()`,
   user.id,enabled,briefingTime,locationName,lat,lon
  );
  return json({ok:true,enabled,briefing_time:briefingTime,location_name:locationName,latitude:lat,longitude:lon});
 }
 if(p==='/api/push/briefing/test'&&req.method==='POST'){
  const pref=await one('SELECT location_name, latitude, longitude FROM daily_briefing_preferences WHERE user_id=$1',user.id).catch(()=>null);
  const wsRow=await one('SELECT timezone FROM workspaces WHERE personal_user_id=$1',user.id).catch(()=>null);
  const userTz=normalizeTimeZone(user.timezone||wsRow?.timezone,DEFAULT_TIMEZONE);
  const {dateStr:todayLocal}=getDateAndTimeInTimeZone(userTz);
  const tomorrowLocal=addDaysToDateString(todayLocal,1);
  const {startIso:dayStartUtc,endIso:dayEndUtc}=dayRangeUtc(todayLocal,tomorrowLocal,userTz);
  const rawTodayEvents=await all(
   `SELECT e.title, e.start, e."end", e.start_at, e.end_at,
           to_char(e.start_date,'YYYY-MM-DD') AS start_date, to_char(e.end_date,'YYYY-MM-DD') AS end_date,
           e.all_day FROM events e
    JOIN members m ON m.calendar_id=e.calendar_id JOIN calendars c ON c.id=e.calendar_id
    WHERE m.user_id=$1 AND c.status='ACTIVE' AND (e.is_cancelled IS NOT TRUE)
      AND (
        (e.all_day AND e.start_date<$3::date AND e.end_date>$2::date)
        OR (NOT e.all_day AND e.start_at<$5::timestamptz AND e.end_at>$4::timestamptz)
      )
    ORDER BY e.all_day DESC, COALESCE(e.start_at,(e.start_date::timestamp AT TIME ZONE $6)) ASC LIMIT 20`,
   user.id,todayLocal,tomorrowLocal,dayStartUtc,dayEndUtc,userTz
  );
  const todayEvents=rawTodayEvents.map(ev=>projectEventToTimeZone(ev,userTz));
  const ddayRow=await one(
   `SELECT e.title, e.start, e.start_at, to_char(e.start_date,'YYYY-MM-DD') AS start_date, e.all_day FROM events e
    JOIN members m ON m.calendar_id=e.calendar_id JOIN calendars c ON c.id=e.calendar_id
    WHERE m.user_id=$1 AND c.status='ACTIVE' AND (e.is_cancelled IS NOT TRUE) AND e.is_dday=true
      AND ((e.all_day AND e.start_date>=$2::date) OR (NOT e.all_day AND e.start_at>=$3::timestamptz))
    ORDER BY COALESCE(e.start_at,(e.start_date::timestamp AT TIME ZONE $4)) ASC LIMIT 1`,
   user.id,todayLocal,dayStartUtc,userTz
  );
  let nearestDday=null;
  if(ddayRow){
   const projected=projectEventToTimeZone(ddayRow,userTz);
   const dDate=String(projected.start_date||projected.start).slice(0,10);
   const diffDays=Math.round((Date.parse(`${dDate}T00:00:00Z`)-Date.parse(`${todayLocal}T00:00:00Z`))/86400000);
   if(diffDays>=0&&diffDays<=365)nearestDday={title:ddayRow.title,diffDays};
  }
  const weatherToday=await fetchTodayWeatherSummary({latitude:pref?.latitude??37.5665,longitude:pref?.longitude??126.9780,date:todayLocal,timeZone:userTz}).catch(()=>null);
  const payload=buildDailyBriefingMessage({todayEvents,weatherToday,nearestDday,locationName:pref?.location_name||'서울'});
  const result=await sendPushToUser({all,run},user.id,payload);
  return json({ok:true,sentCount:result.sentCount,preview:payload.body});
 }
 if(p==='/api/me/google-calendar' && req.method==='DELETE'){
  const credentials=await clearGoogleCalendar(user.id);
  let remoteRevoked=true;
  for(const acc of credentials){
   const stored=acc.refresh_token||acc.access_token;if(!stored)continue;
   try{
    const response=await fetch('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:decryptToken(stored,user.id)}),signal:AbortSignal.timeout(10000)});
    const invalidToken=response.status===400&&(await response.json().catch(()=>({}))).error==='invalid_token';
    remoteRevoked=remoteRevoked&&(response.ok||invalidToken);
   }catch{remoteRevoked=false;}
  }
  return json({ok:true,remoteRevoked});
 }
 if(p==='/api/me/calendar-migration/sources' && req.method==='GET')return json(await calendarMigration.listSources(user.id));
 if(p==='/api/me/calendar-migration/preview' && req.method==='POST')return json(await calendarMigration.preview(user.id,await body(req)));
 if(p==='/api/me/calendar-migration/commit' && req.method==='POST')return json(await calendarMigration.commit(user.id,await body(req)));
 if(p==='/api/me/calendar-connections' && req.method==='GET'){
  const connections = await all('SELECT id, provider, account_email, connection_status, last_sync_at, last_sync_error, created_at, updated_at FROM calendar_connections WHERE user_id=$1 ORDER BY created_at', user.id);
  for(const conn of connections){
   const rows = await all('SELECT id, calendar_id, external_calendar_id, calendar_url, display_name, color, is_enabled, is_read_only, sync_direction, last_sync_at FROM external_calendars WHERE connection_id=$1 ORDER BY display_name', conn.id);
   conn.calendars = rows.map(cal=>({id:cal.id,calendarId:cal.calendar_id,externalCalendarId:cal.external_calendar_id,calendarUrl:cal.calendar_url,displayName:cal.display_name,color:cal.color,isEnabled:cal.is_enabled,isReadOnly:cal.is_read_only,syncDirection:cal.sync_direction,lastSyncAt:cal.last_sync_at}));
  }
  return json({syncIntervalMinutes:Number(process.env.CALDAV_SYNC_INTERVAL_MS||15*60*1000)/60000,connections:connections.map(conn=>({id:conn.id,provider:conn.provider,accountEmail:conn.account_email,connectionStatus:conn.connection_status,lastSyncAt:conn.last_sync_at,lastSyncError:conn.last_sync_error,createdAt:conn.created_at,updatedAt:conn.updated_at,calendars:conn.calendars}))});
 }
 if(p==='/api/me/calendar-connections/icloud' && req.method==='POST'){
  const b = await body(req);
  const email = typeof b.email==='string'?b.email.trim():'';
  const password = typeof b.password==='string'?b.password.trim():'';
  if(!email || !email.includes('@') || email.length > 255) fail(400, '올바른 Apple 계정 이메일을 입력해 주세요.');
  if(!password || password.length < 4 || password.length > 100) fail(400, 'Apple 앱 암호를 입력해 주세요.');

  let discovery;
  try {
   discovery = await discoverICloudCalendars(email, password);
  } catch(err) {
   if(err.status === 401) fail(401, 'Apple 계정 이메일 또는 앱 암호가 올바르지 않습니다.');
   fail(502, err.message || 'iCloud CalDAV 서버 연결에 실패했습니다.');
  }

  const encrypted = encryptSecret(password, `icloud:${user.id}`);
  const connId = randomUUID();
  const createdCalendars = [];

  await transaction(async client => {
   const upsertConn = await client.query(`
    INSERT INTO calendar_connections(id, user_id, provider, account_email, encrypted_credentials, connection_status, last_sync_at, last_sync_error)
    VALUES($1, $2, 'icloud', $3, $4, 'connected', now(), NULL)
    ON CONFLICT(user_id, provider, account_email)
    DO UPDATE SET encrypted_credentials = EXCLUDED.encrypted_credentials, connection_status = 'connected', last_sync_error = NULL, updated_at = now()
    RETURNING id
   `, [connId, user.id, email, encrypted]);

   const activeConnId = upsertConn.rows[0].id;

   for(const cal of discovery.calendars){
    const extCalId = randomUUID();
    const upsertExt = await client.query(`
     INSERT INTO external_calendars(id, connection_id, external_calendar_id, calendar_url, display_name, color, is_enabled, is_read_only, sync_direction, sync_token)
     VALUES($1, $2, $3, $4, $5, $6, true, $7, 'read_only', $8)
     ON CONFLICT(connection_id, external_calendar_id)
     DO UPDATE SET calendar_url = EXCLUDED.calendar_url, display_name = EXCLUDED.display_name, is_read_only = EXCLUDED.is_read_only, updated_at = now()
     RETURNING id, calendar_id, is_enabled, sync_direction
    `, [extCalId, activeConnId, cal.externalCalendarId, cal.calendarUrl, cal.displayName, cal.color, cal.isReadOnly, cal.syncToken || cal.ctag || null]);

    const record = upsertExt.rows[0];

    if(!record.calendar_id && record.is_enabled){
     const internalCalId = randomUUID();
     const slug = randomBytes(8).toString('hex');
     const dwmColor = cal.dwmColor || hexToClosestDwmColor(cal.color);
     const calName = `iCloud - ${cal.displayName}`.slice(0, 50);

     await client.query('INSERT INTO calendars(id, name, owner, slug, color) VALUES($1, $2, $3, $4, $5)', [internalCalId, calName, user.id, slug, dwmColor]);
     await client.query('INSERT INTO members(calendar_id, user_id, role) VALUES($1, $2, $3)', [internalCalId, user.id, 'owner']);
     await client.query('UPDATE external_calendars SET calendar_id = $1 WHERE id = $2', [internalCalId, record.id]);
     await client.query("UPDATE calendars SET source_provider='icloud' WHERE id=$1",[internalCalId]);
     createdCalendars.push(record.id);
    } else if(record.is_enabled) {
     createdCalendars.push(record.id);
    }
   }
  });

  for(const extId of createdCalendars){
   syncEngine.syncExternalCalendar(extId).catch(err => console.warn('Initial sync error for', extId, err.message));
  }

  return json({ ok: true, count: discovery.calendars.length }, 201);
 }
 const patchExtCal = p.match(/^\/api\/me\/external-calendars\/([\w-]+)$/);
 if(patchExtCal && req.method==='PATCH'){
  const extId = patchExtCal[1];
  const ec = await one(`
   SELECT ec.*, cc.user_id, cc.account_email
   FROM external_calendars ec
   JOIN calendar_connections cc ON cc.id = ec.connection_id
   WHERE ec.id = $1 AND cc.user_id = $2
  `, extId, user.id);
  if(!ec) fail(404, '연동된 캘린더를 찾을 수 없습니다.');

  const b = await body(req);
  const isEnabled = b.isEnabled !== undefined ? Boolean(b.isEnabled) : ec.is_enabled;
  let syncDirection = b.syncDirection || ec.sync_direction;

  if(!['read_only', 'two_way'].includes(syncDirection)) fail(400, '동기화 방향을 확인해 주세요.');
  if(syncDirection === 'two_way' && ec.is_read_only) fail(400, '읽기 전용 캘린더는 양방향 동기화할 수 없습니다.');

  let linkedCalId = ec.calendar_id;
  await transaction(async client => {
   if(isEnabled && !linkedCalId){
    linkedCalId = randomUUID();
    const slug = randomBytes(8).toString('hex');
    const dwmColor = hexToClosestDwmColor(ec.color);
    const calName = `iCloud - ${ec.display_name}`.slice(0, 50);

    await client.query('INSERT INTO calendars(id, name, owner, slug, color) VALUES($1, $2, $3, $4, $5)', [linkedCalId, calName, user.id, slug, dwmColor]);
    await client.query('INSERT INTO members(calendar_id, user_id, role) VALUES($1, $2, $3)', [linkedCalId, user.id, 'owner']);
    await client.query("UPDATE calendars SET source_provider='icloud' WHERE id=$1",[linkedCalId]);
   }

   await client.query(`
    UPDATE external_calendars
    SET is_enabled = $1, sync_direction = $2, calendar_id = $3, updated_at = now()
    WHERE id = $4
   `, [isEnabled, syncDirection, linkedCalId, extId]);
  });

  if(isEnabled) {
   syncEngine.syncExternalCalendar(extId).catch(err => console.warn('Sync error on toggle:', err.message));
  }

  return json({ ok: true, isEnabled, syncDirection });
 }
 const unlinkExtCal = p.match(/^\/api\/me\/external-calendars\/([\w-]+)$/);
 if(unlinkExtCal && req.method==='DELETE'){
  const extId=unlinkExtCal[1];
  const ec=await one(`SELECT ec.id, ec.calendar_id, cc.user_id FROM external_calendars ec JOIN calendar_connections cc ON cc.id=ec.connection_id WHERE ec.id=$1 AND cc.user_id=$2`,extId,user.id);
  if(!ec)fail(404,'연동된 캘린더를 찾을 수 없습니다.');
  await run('DELETE FROM external_calendars WHERE id=$1',extId);
  return json({ok:true,keptCalendarId:ec.calendar_id});
 }
 const syncExtCal = p.match(/^\/api\/me\/external-calendars\/([\w-]+)\/sync$/);
 if(syncExtCal && req.method==='POST'){
  const extId = syncExtCal[1];
  const ec = await one(`
   SELECT ec.id
   FROM external_calendars ec
   JOIN calendar_connections cc ON cc.id = ec.connection_id
   WHERE ec.id = $1 AND cc.user_id = $2
  `, extId, user.id);
  if(!ec) fail(404, '연동된 캘린더를 찾을 수 없습니다.');

  const result = await syncEngine.syncExternalCalendar(extId);
  return json({ ok: true, ...result });
 }
 const syncConn = p.match(/^\/api\/me\/calendar-connections\/([\w-]+)\/sync$/);
 if(syncConn && req.method==='POST'){
  const connId = syncConn[1];
  const conn = await one('SELECT id FROM calendar_connections WHERE id = $1 AND user_id = $2', connId, user.id);
  if(!conn) fail(404, '연동 계정을 찾을 수 없습니다.');

  const results = await syncEngine.syncCalendarConnection(connId);
  return json({ ok: true, results });
 }
 const delConn = p.match(/^\/api\/me\/calendar-connections\/([\w-]+)$/);
 if(delConn && req.method==='DELETE'){
  const connId = delConn[1];
  const conn = await one('SELECT id FROM calendar_connections WHERE id = $1 AND user_id = $2', connId, user.id);
  if(!conn) fail(404, '연동 계정을 찾을 수 없습니다.');

  const b = await body(req).catch(() => ({}));
  const deleteEvents = Boolean(b.deleteEvents || url.searchParams.get('deleteEvents') === 'true');

  await transaction(async client => {
   if(deleteEvents){
    const linkedCals = (await client.query('SELECT calendar_id FROM external_calendars WHERE connection_id = $1 AND calendar_id IS NOT NULL', [connId])).rows;
    for(const row of linkedCals){
     await client.query('DELETE FROM calendars WHERE id = $1', [row.calendar_id]);
    }
   }
   await client.query('DELETE FROM calendar_connections WHERE id = $1 AND user_id = $2', [connId, user.id]);
  });

  return json({ ok: true });
 }
 if(p==='/api/schedule-shares' && req.method==='GET'){
  if(!user) fail(401,'로그인이 필요합니다.');
  const rows = await all(`
    SELECT s.*,
           c.name as calendar_name,
           COUNT(DISTINCT v.id)::int as visitor_count,
           COALESCE(SUM(v.view_count), 0)::int as total_views,
           MAX(v.last_seen_at) as last_viewed_at
    FROM schedule_shares s
    LEFT JOIN calendars c ON c.id = s.calendar_id
    LEFT JOIN schedule_share_visitors v ON v.share_id = s.id
    WHERE s.user_id = $1
    GROUP BY s.id, c.name
    ORDER BY s.created_at DESC
  `, user.id);

  return json(rows.map(r => ({
    ...r,
    url: `${origin}/s/${r.token}`,
    is_expired: Boolean(r.expires_at && new Date(r.expires_at) < new Date())
  })));
 }
 if(p==='/api/schedule-shares' && req.method==='POST'){
  if(!user) fail(401,'로그인이 필요합니다.');
  const b = await body(req);
  const period = b.period;
  if(!['day', 'week', 'month'].includes(period)) fail(400, '공유 기간(하루, 일주일, 이번 달)을 확인해 주세요.');

  let calendarId = b.calendar_id;
  let shareTz = user.timezone || null;
  if(calendarId && calendarId !== 'all') {
    const m = await one('SELECT w.timezone FROM members m JOIN calendars c ON c.id=m.calendar_id LEFT JOIN workspaces w ON w.id=c.workspace_id WHERE m.calendar_id=$1 AND m.user_id=$2', calendarId, user.id);
    if(!m) fail(404, '캘린더를 찾을 수 없습니다.');
    shareTz = shareTz || m.timezone;
  } else {
    calendarId = null;
    if (!shareTz) {
      const ws = await one('SELECT timezone FROM workspaces WHERE personal_user_id=$1', user.id).catch(()=>null);
      shareTz = ws?.timezone || null;
    }
  }

  let targetDate = b.target_date;
  if(!targetDate || typeof targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    targetDate = todayInTimeZone(normalizeTimeZone(shareTz, DEFAULT_TIMEZONE));
  }

  let title = typeof b.title === 'string' ? b.title.trim() : '';
  if(!title) {
    const periodNames = { day: '하루 일정', week: '이번 주 일정', month: '이번 달 일정' };
    title = `${user.name}님의 ${periodNames[period]}`;
  }
  if(title.length > 100) title = title.slice(0, 100);

  let expiresAt = null;
  const expiresIn = b.expires_in || '1d';
  const now = Date.now();
  if(expiresIn === '1h') expiresAt = new Date(now + 3600_000);
  else if(expiresIn === '1d') expiresAt = new Date(now + 86400_000);
  else if(expiresIn === '3d') expiresAt = new Date(now + 3 * 86400_000);
  else if(expiresIn === '7d') expiresAt = new Date(now + 7 * 86400_000);
  else if(expiresIn === '30d') expiresAt = new Date(now + 30 * 86400_000);
  else if(expiresIn === 'never') expiresAt = null;
  else if(typeof expiresIn === 'string' && !isNaN(Date.parse(expiresIn))) {
    expiresAt = new Date(expiresIn);
    if(expiresAt <= new Date()) fail(400, '만료 일시는 현재 이후여야 합니다.');
  }

  const id = randomUUID();
  const token = randomBytes(8).toString('base64url');

  await run(`
    INSERT INTO schedule_shares(id, token, user_id, calendar_id, title, period, target_date, expires_at)
    VALUES($1, $2, $3, $4, $5, $6, $7, $8)
  `, id, token, user.id, calendarId, title, period, targetDate, expiresAt);

  return json({
    id,
    token,
    url: `${origin}/s/${token}`,
    title,
    period,
    target_date: targetDate,
    expires_at: expiresAt
  }, 201);
 }
 const shareImportMatch = p.match(/^\/api\/schedule-shares\/([a-zA-Z0-9_-]+)\/import$/);
 if(shareImportMatch && req.method === 'POST'){
  if(!user) fail(401, '로그인이 필요합니다.');
  const { share, isExpired, isRevoked, events: sharedEvents } = await loadShareWithEvents(shareImportMatch[1]);
  if(!share) fail(404, '공유 일정을 찾을 수 없습니다.');
  if(isExpired || isRevoked) fail(410, '공유 기간이 만료되었거나 중단된 일정입니다.');
  const editableCal = await one(`
    SELECT c.id, c.name
    FROM calendars c
    JOIN members m ON m.calendar_id = c.id
    LEFT JOIN calendar_order o ON o.calendar_id = c.id AND o.user_id = m.user_id
    WHERE m.user_id = $1 AND c.status = 'ACTIVE' AND m.role IN ('owner', 'editor')
      AND (c.source_provider IS NULL OR c.source_provider != 'google')
      AND NOT EXISTS (SELECT 1 FROM external_calendars ec WHERE ec.calendar_id = c.id AND (ec.is_read_only OR ec.sync_direction = 'read_only'))
    ORDER BY o.sort_order NULLS LAST, c.created_at, c.id
    LIMIT 1
  `, user.id);
  const result = await transaction(async client => {
    let targetCalId = editableCal?.id;
    if(!targetCalId){
      const created = await ensureDefaultCalendar(client, user.id);
      if(created) targetCalId = created.id;
      else {
        const id = randomUUID(), slug = randomBytes(4).toString('hex');
        await client.query('INSERT INTO calendars(id,name,owner,slug) VALUES($1,$2,$3,$4)', [id, '내 캘린더', user.id, slug]);
        await client.query('INSERT INTO members(calendar_id,user_id,role) VALUES($1,$2,$3)', [id, user.id, 'owner']);
        targetCalId = id;
      }
    }
    const existingRows = (await client.query(`SELECT title, start, "end", start_at, end_at, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date, all_day FROM events WHERE calendar_id=$1`, [targetCalId])).rows;
    const eventKey = r => r.all_day ? `${r.title}\u0000d:${r.start_date||String(r.start).slice(0,10)}\u0000${r.end_date||String(r.end).slice(0,10)}` : `${r.title}\u0000t:${r.start_at?new Date(r.start_at).toISOString():r.start}\u0000${r.end_at?new Date(r.end_at).toISOString():r.end}`;
    const seen = new Set(existingRows.map(eventKey));
    let importedCount = 0, skippedCount = 0;
    for(const ev of sharedEvents){
      const key = eventKey(ev);
      if(seen.has(key)){ skippedCount++; continue; }
      seen.add(key);
      const isAllDay = Boolean(ev.all_day);
      const sDate = isAllDay ? (ev.start_date || String(ev.start).slice(0, 10)) : null;
      const eDate = isAllDay ? (ev.end_date || String(ev.end).slice(0, 10)) : null;
      const sAt = isAllDay ? null : (ev.start_at || parseToUtcDate(ev.start, share.workspace_timezone || DEFAULT_TIMEZONE).toISOString());
      const eAt = isAllDay ? null : (ev.end_at || parseToUtcDate(ev.end, share.workspace_timezone || DEFAULT_TIMEZONE).toISOString());
      await client.query(
        'INSERT INTO events(id,calendar_id,title,start,"end",start_at,end_at,start_date,end_date,all_day,color,category,notes,location,is_todo,completed,reminder_enabled,reminder_minutes,is_dday,is_cancelled) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,false,10,$17,false)',
        [randomUUID(), targetCalId, ev.title, isAllDay?`${sDate}T00:00`:sAt, isAllDay?`${eDate}T00:00`:eAt, sAt, eAt, sDate, eDate, isAllDay, EVENT_COLORS.includes(ev.color)?ev.color:'sage', ev.category||'', ev.notes||'', String(ev.location||'').slice(0,200), Boolean(ev.is_todo), Boolean(ev.completed), Boolean(ev.is_dday)]
      );
      importedCount++;
    }
    return { calendarId: targetCalId, importedCount, skippedCount };
  });
  if(result.importedCount > 0) broadcast(result.calendarId, 'change');
  return json({ ok: true, ...result });
 }
 const shareDetailsMatch = p.match(/^\/api\/schedule-shares\/([a-zA-Z0-9_-]+)$/);
 if(shareDetailsMatch){
  if(!user) fail(401, '로그인이 필요합니다.');
  const shareId = shareDetailsMatch[1];

  if(req.method === 'GET'){
    const share = await one(`
      SELECT s.*, c.name as calendar_name
      FROM schedule_shares s
      LEFT JOIN calendars c ON c.id=s.calendar_id
      WHERE s.id=$1 AND s.user_id=$2
    `, shareId, user.id);
    if(!share) fail(404, '공유 링크를 찾을 수 없습니다.');

    const visitors = await all(`
      SELECT v.*, u.name as logged_user_name
      FROM schedule_share_visitors v
      LEFT JOIN users u ON u.id = v.user_id
      WHERE v.share_id = $1
      ORDER BY v.last_seen_at DESC
    `, shareId);

    const recentViews = await all(`
      SELECT w.*, v.visitor_session_id, v.device_info
      FROM schedule_share_views w
      JOIN schedule_share_visitors v ON v.id = w.visitor_id
      WHERE w.share_id = $1
      ORDER BY w.viewed_at DESC
      LIMIT 50
    `, shareId);

    return json({
      share: {
        ...share,
        url: `${origin}/s/${share.token}`,
        is_expired: Boolean(share.expires_at && new Date(share.expires_at) < new Date())
      },
      visitors,
      recent_views: recentViews
    });
  }

  if(req.method === 'DELETE'){
    const result = await run('DELETE FROM schedule_shares WHERE id=$1 AND user_id=$2', shareId, user.id);
    if(!result.rowCount) fail(404, '공유 링크를 찾을 수 없습니다.');
    return json({ ok: true });
  }

  if(req.method === 'PATCH'){
    const b = await body(req);
    if(typeof b.is_revoked === 'boolean'){
      await run('UPDATE schedule_shares SET is_revoked=$1, updated_at=now() WHERE id=$2 AND user_id=$3', b.is_revoked, shareId, user.id);
      return json({ ok: true, is_revoked: b.is_revoked });
    }
    fail(400, '잘못된 수정 요청입니다.');
  }
 }
 const eventCollabMatch = p.match(/^\/api\/events\/([^/]+)\/(collaboration|rsvp|comments|reactions)(?:\/([^/]+))?$/);
 if (eventCollabMatch) {
  const [, targetEventId, action, subId] = eventCollabMatch;
  const ev = await one(
   `SELECT e.id, e.calendar_id, e.title, e.created_by, e.updated_by, c.name AS calendar_name, m.role,
           cu.name AS creator_name, uu.name AS updater_name
    FROM events e
    JOIN calendars c ON c.id = e.calendar_id
    JOIN members m ON m.calendar_id = e.calendar_id AND m.user_id = $2
    LEFT JOIN users cu ON cu.id = e.created_by
    LEFT JOIN users uu ON uu.id = e.updated_by
    WHERE e.id = $1 AND c.status = 'ACTIVE'`,
   targetEventId, user.id
  );
  if (!ev) fail(404, '일정을 찾을 수 없습니다.');

  if (action === 'collaboration' && req.method === 'GET') {
   const [memberCountRow, rsvps, comments, reactions] = await Promise.all([
    one('SELECT count(*)::int AS cnt FROM members WHERE calendar_id=$1', ev.calendar_id),
    all('SELECT r.user_id, r.status, r.updated_at, u.name FROM event_rsvps r JOIN users u ON u.id=r.user_id WHERE r.event_id=$1 ORDER BY r.updated_at ASC', ev.id),
    all('SELECT c.id, c.user_id, c.body, c.created_at, u.name FROM event_comments c JOIN users u ON u.id=c.user_id WHERE c.event_id=$1 AND c.deleted_at IS NULL ORDER BY c.created_at ASC LIMIT 100', ev.id),
    all('SELECT r.emoji, r.user_id, u.name FROM event_reactions r JOIN users u ON u.id=r.user_id WHERE r.event_id=$1 ORDER BY r.created_at ASC', ev.id)
   ]);
   return json({
    eventId: ev.id,
    memberCount: memberCountRow?.cnt || 1,
    creatorName: ev.creator_name || null,
    updaterName: ev.updater_name || null,
    rsvps,
    comments,
    reactions,
    currentUserId: user.id,
    canModerate: ev.role === 'owner'
   });
  }

  if (action === 'rsvp' && req.method === 'PUT') {
   const b = await body(req);
   const status = String(b.status || '').trim();
   if (!['going', 'maybe', 'declined'].includes(status)) fail(400, '참석 상태를 확인해 주세요.');
   await run(
    'INSERT INTO event_rsvps(event_id, user_id, status, updated_at) VALUES($1,$2,$3,now()) ON CONFLICT(event_id, user_id) DO UPDATE SET status=excluded.status, updated_at=now()',
    ev.id, user.id, status
   );
   const label = status === 'going' ? '참석' : status === 'maybe' ? '미정' : '불참';
   await recordCalendarActivity(run, { calendarId: ev.calendar_id, eventId: ev.id, actorId: user.id, actorName: user.name, action: 'rsvp', summary: `'${ev.title}' 일정에 '${label}'으로 응답했어요.` });
   broadcast(ev.calendar_id, 'event-collab');
   return json({ ok: true, status });
  }

  if (action === 'comments' && req.method === 'POST') {
   const b = await body(req);
   const text = typeof b.body === 'string' ? b.body.trim() : '';
   if (!validText(text, 500)) fail(400, '댓글은 1~500자로 입력해 주세요.');
   const cid = randomUUID();
   await run('INSERT INTO event_comments(id, event_id, calendar_id, user_id, body) VALUES($1,$2,$3,$4,$5)', cid, ev.id, ev.calendar_id, user.id, text);
   await recordCalendarActivity(run, { calendarId: ev.calendar_id, eventId: ev.id, actorId: user.id, actorName: user.name, action: 'comment', summary: `'${ev.title}'에 댓글: ${text.slice(0, 60)}` });
   notifyCalendarActivity({ all, run }, { calendarId: ev.calendar_id, calendarName: ev.calendar_name, actorUserId: user.id, actorName: user.name, action: 'comment', eventTitle: `${ev.title} — ${text.slice(0, 40)}` }).catch(() => {});
   broadcast(ev.calendar_id, 'event-collab');
   return json({ ok: true, id: cid }, 201);
  }

  if (action === 'comments' && req.method === 'DELETE' && subId) {
   const existing = await one('SELECT id, user_id FROM event_comments WHERE id=$1 AND event_id=$2 AND deleted_at IS NULL', subId, ev.id);
   if (!existing) fail(404, '댓글을 찾을 수 없습니다.');
   if (existing.user_id !== user.id && ev.role !== 'owner') fail(403, '댓글을 삭제할 권한이 없습니다.');
   await run('UPDATE event_comments SET deleted_at=now() WHERE id=$1', subId);
   broadcast(ev.calendar_id, 'event-collab');
   return json({ ok: true });
  }

  if (action === 'reactions' && req.method === 'POST') {
   const b = await body(req);
   const emoji = typeof b.emoji === 'string' ? b.emoji.trim() : '';
   if (!ALLOWED_REACTION_EMOJIS.includes(emoji)) fail(400, '지원하지 않는 이모지입니다.');
   const existing = await one('SELECT 1 FROM event_reactions WHERE event_id=$1 AND user_id=$2 AND emoji=$3', ev.id, user.id, emoji);
   if (existing) {
    await run('DELETE FROM event_reactions WHERE event_id=$1 AND user_id=$2 AND emoji=$3', ev.id, user.id, emoji);
   } else {
    await run('INSERT INTO event_reactions(event_id, user_id, emoji) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', ev.id, user.id, emoji);
   }
   broadcast(ev.calendar_id, 'event-collab');
   return json({ ok: true, active: !existing });
  }
 }

 if (p === '/api/messages' && req.method === 'GET') {
  const box = url.searchParams.get('box') === 'sent' ? 'sent' : 'inbox';
  return json(await listDirectMessages({ all, one, userId: user.id, box }));
 }
 if (p === '/api/messages/contacts' && req.method === 'GET') {
  const contacts = await listMessageContacts({ all, userId: user.id });
  return json({ contacts });
 }
 if (p === '/api/messages' && req.method === 'POST') {
  const b = await body(req);
  const created = await sendDirectMessage({
   one,
   run,
   sender: user,
   recipientId: b.recipientId,
   recipientEmail: b.recipientEmail,
   body: b.body,
   clients,
   sendPush: sendPushToUser
  });
  return json(created, 201);
 }
 if (p === '/api/messages/read' && req.method === 'POST') {
  const b = await body(req);
  return json(await markDirectMessageRead({ run, one, userId: user.id, messageId: b.messageId }));
 }
 const msgDelMatch = p.match(/^\/api\/messages\/([\w-]+)$/);
 if (msgDelMatch && req.method === 'DELETE') {
  return json(await deleteDirectMessage({ one, run, userId: user.id, messageId: msgDelMatch[1] }));
 }

 const pollConfirmMatch = p.match(/^\/api\/polls\/([^/]+)\/confirm$/);
 if (pollConfirmMatch && req.method === 'POST') {
  const pollId = pollConfirmMatch[1];
  const poll = await one('SELECT * FROM schedule_polls WHERE id=$1', pollId);
  if (!poll) fail(404, '투표를 찾을 수 없습니다.');
  await writeAccess(poll.calendar_id, user);
  const b = await body(req);
  const option = await one('SELECT * FROM schedule_poll_options WHERE id=$1 AND poll_id=$2', String(b.option_id || ''), poll.id);
  if (!option) fail(404, '선택한 후보 시간을 찾을 수 없습니다.');
  const newEventId = randomUUID();
  const pollCalTz = (await one('SELECT w.timezone FROM calendars c LEFT JOIN workspaces w ON w.id=c.workspace_id WHERE c.id=$1', poll.calendar_id))?.timezone;
  const pollTz = normalizeTimeZone(user.timezone || pollCalTz, DEFAULT_TIMEZONE);
  const pollStartAt = parseToUtcDate(option.start_time, pollTz).toISOString();
  const pollEndAt = parseToUtcDate(option.end_time, pollTz).toISOString();
  await transaction(async client => {
   await client.query(
    'INSERT INTO events(id,calendar_id,title,start,"end",start_at,end_at,color,notes,category,all_day,is_todo,completed,reminder_enabled,reminder_minutes,is_dday,is_cancelled,location,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$4,$5,$6,$7,$8,false,false,false,false,10,false,false,$9,$10,$10)',
    [newEventId, poll.calendar_id, poll.title, pollStartAt, pollEndAt, 'sage', '약속 시간 투표로 확정된 일정이에요.', '약속', poll.location || '', user.id]
   );
   await client.query("UPDATE schedule_polls SET status='CONFIRMED', confirmed_event_id=$1 WHERE id=$2", [newEventId, poll.id]);
  });
  await recordCalendarActivity(run, { calendarId: poll.calendar_id, eventId: newEventId, actorId: user.id, actorName: user.name, action: 'poll_confirm', summary: `'${poll.title}' 약속 시간을 확정했어요.` });
  broadcast(poll.calendar_id, 'change');
  return json({ ok: true, eventId: newEventId });
 }

 if(p==='/api/workspaces'&&req.method==='GET')return json(await listWorkspaces({all,userId:user.id}));
 if(p==='/api/workspaces'&&req.method==='POST'){const b=await body(req);return json(await createWorkspace({transaction,userId:user.id,name:b.name,timezone:b.timezone}),201);}
 const workspaceInviteJoin=p.match(/^\/api\/workspace-invites\/([A-Za-z0-9_-]+)$/);
 if(workspaceInviteJoin&&req.method==='POST')return json(await acceptWorkspaceInvite({transaction,userId:user.id,token:workspaceInviteJoin[1]}));
 const workspaceRoute=p.match(/^\/api\/workspaces\/([\w-]+)(?:\/(members|invites|logo)(?:\/([^/]{1,300}))?)?$/);
 if(workspaceRoute){
  const [,workspaceId,section,rawTarget]=workspaceRoute;let targetId=rawTarget;if(rawTarget){try{targetId=decodeURIComponent(rawTarget);}catch{fail(400,'잘못된 요청입니다.');}}
  if(!section&&req.method==='GET'){const data=await getWorkspace({one,all,userId:user.id,workspaceId});return json({...data,logo:await workspaceLogoInfo({one,workspaceId})});}
  if(section==='logo'&&!targetId&&req.method==='GET'){
   const logo=await one('SELECT w.logo_data,w.logo_type FROM workspaces w JOIN workspace_members wm ON wm.workspace_id=w.id AND wm.user_id=$2 WHERE w.id=$1',workspaceId,user.id);
   if(!logo?.logo_data)fail(404,'로고가 없습니다.');
   res.writeHead(200,{'Content-Type':logo.logo_type,'Cache-Control':'private, max-age=300','Content-Security-Policy':"default-src 'none'; sandbox",'Content-Disposition':'inline'});
   return res.end(req.method==='HEAD'?undefined:logo.logo_data);
  }
  if(section==='logo'&&!targetId&&req.method==='PUT'){const b=await body(req,400000);return json(await setWorkspaceLogo({transaction,actorId:user.id,workspaceId,input:b}));}
  if(section==='logo'&&!targetId&&req.method==='DELETE')return json(await clearWorkspaceLogo({transaction,actorId:user.id,workspaceId}));
  if(!section&&req.method==='PATCH'){const b=await body(req);return json(await updateWorkspace({transaction,actorId:user.id,workspaceId,name:b.name,timezone:b.timezone}));}
  if(section==='invites'&&!targetId&&req.method==='POST'){const b=await body(req);const invite=await createWorkspaceInvite({transaction,actorId:user.id,workspaceId,role:b.role});return json({...invite,url:`${origin}/invite/workspace/${invite.token}`},201);}
  if(section==='invites'&&targetId&&req.method==='DELETE')return json(await revokeWorkspaceInvite({transaction,actorId:user.id,workspaceId,inviteId:targetId}));
  if(section==='members'&&targetId&&req.method==='PATCH'){const b=await body(req);return json(await updateWorkspaceMemberRole({transaction,actorId:user.id,workspaceId,targetUserId:targetId,role:b.role}));}
  if(section==='members'&&targetId&&req.method==='DELETE'){const result=await removeWorkspaceMember({transaction,actorId:user.id,workspaceId,targetUserId:targetId});for(const [cid,c] of clients)if(c.user.id===targetId&&result.calendars.includes(c.calendar)){clients.delete(cid);c.res.write('event: access-revoked\ndata: {}\n\n');c.res.end();}for(const calendarId of result.calendars){broadcast(calendarId,'presence');broadcast(calendarId,'members');broadcast(calendarId);}return json({ok:true});}
  fail(404,'경로를 찾을 수 없습니다.');
 }
 if(p==='/api/calendars' && req.method==='GET')return json(await all("SELECT c.*,m.role,w.timezone AS workspace_timezone,c.source_provider='google' AS is_google,(c.source_provider='icloud' OR EXISTS(SELECT 1 FROM external_calendars ec WHERE ec.calendar_id=c.id)) AS is_icloud,(m.role='viewer' OR c.source_provider='google' OR EXISTS(SELECT 1 FROM external_calendars ec WHERE ec.calendar_id=c.id AND (ec.is_read_only OR ec.sync_direction='read_only'))) AS read_only,CASE WHEN w.kind='team' THEN wm.role='admin' OR (m.role IN ('owner','editor') AND wm.role='member') ELSE m.role IN ('owner','editor') END AS can_share_links FROM calendars c JOIN members m ON m.calendar_id=c.id JOIN workspaces w ON w.id=c.workspace_id LEFT JOIN workspace_members wm ON wm.workspace_id=w.id AND wm.user_id=m.user_id LEFT JOIN calendar_order o ON o.calendar_id=c.id AND o.user_id=m.user_id WHERE m.user_id=$1 AND c.status='ACTIVE' ORDER BY o.sort_order NULLS LAST,c.created_at,c.id",user.id));
 if(p==='/api/calendars/order'&&req.method==='PUT'){
  const b=await body(req),ids=b.calendarIds;
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string')||new Set(ids).size!==ids.length)fail(400,'캘린더 순서를 확인해 주세요.');
  await transaction(async client=>{
   await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[user.id]);
   const owned=(await client.query("SELECT c.id FROM calendars c JOIN members m ON m.calendar_id=c.id WHERE m.user_id=$1 AND c.status='ACTIVE'",[user.id])).rows;
   if(owned.length!==ids.length||owned.some(c=>!ids.includes(c.id)))fail(409,'캘린더 목록이 변경되었습니다. 새로고침해 주세요.');
   for(const [index,id]of ids.entries())await client.query('INSERT INTO calendar_order(user_id,calendar_id,sort_order) VALUES($1,$2,$3) ON CONFLICT(user_id,calendar_id) DO UPDATE SET sort_order=EXCLUDED.sort_order',[user.id,id,index]);
  });return json({ok:true});
 }
 if(p==='/api/calendars' && req.method==='POST'){const b=await body(req);if(!validText(b.name,50))fail(400,'캘린더 이름을 입력해 주세요.');let slug=typeof b.slug==='string'?b.slug.trim().toLowerCase():'';if(slug){if(!/^[a-z0-9_-]{2,50}$/.test(slug))fail(400,'캘린더 주소는 2~50자의 영문 소문자, 숫자, 하이픈, 밑줄만 가능합니다.');if(['api','auth','invite','admin','en','ko','ja','settings','app.js','style.css'].includes(slug))fail(400,'사용할 수 없는 주소입니다.');const exists=await one('SELECT id FROM calendars WHERE slug=$1',slug);if(exists)fail(409,'이미 사용 중인 캘린더 주소입니다.');}else slug=randomBytes(4).toString('hex');const id=randomUUID();const requestedWorkspace=typeof b.workspace_id==='string'&&b.workspace_id?b.workspace_id:null;const workspaceId=await transaction(async client=>{const workspaceId=await calendarWorkspaceFor({client,userId:user.id,workspaceId:requestedWorkspace});await client.query('INSERT INTO calendars(id,name,owner,slug,workspace_id) VALUES($1,$2,$3,$4,$5)',[id,b.name.trim(),user.id,slug,workspaceId]);await client.query('INSERT INTO members VALUES($1,$2,$3)',[id,user.id,'owner']);return workspaceId;});return json({id,slug,workspace_id:workspaceId},201);}
 const join=p.match(/^\/api\/invite\/([A-Za-z0-9_-]+)$/);
 if(join && req.method==='POST'){
 const result=await transaction(async client=>{
  const t=hash(join[1]);
  const found=(await client.query('SELECT calendar_id FROM invites WHERE token=$1',[t])).rows[0];
  if(!found)fail(404,'초대 링크가 만료되었거나 취소되었습니다.');
  const calendar=(await client.query("SELECT id FROM calendars WHERE id=$1 AND status='ACTIVE' FOR UPDATE",[found.calendar_id])).rows[0];
  if(!calendar)fail(404,'보관된 캘린더입니다.');
  const invite=(await client.query('SELECT * FROM invites WHERE token=$1 AND expires>$2 FOR UPDATE',[t,Date.now()])).rows[0];
  if(!invite)fail(404,'초대 링크가 만료되었거나 취소되었습니다.');
  const removed=(await client.query('SELECT removed_at FROM removed_members WHERE calendar_id=$1 AND user_id=$2',[calendar.id,user.id])).rows[0];
  if(removed&&Number(invite.created_at)<=Number(removed.removed_at))fail(403,'참여가 해제된 캘린더입니다. 관리자에게 새 초대 링크를 요청해 주세요.');
  await client.query('INSERT INTO members VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[calendar.id,user.id,invite.role]);
  await joinCalendarWorkspaceAsGuest({client,calendarId:calendar.id,userId:user.id});
  await client.query('DELETE FROM removed_members WHERE calendar_id=$1 AND user_id=$2',[calendar.id,user.id]);
  const signupId=randomUUID();
  await client.query('INSERT INTO invite_signups(id,invite_token,calendar_id,user_id,joined_at) VALUES($1,$2,$3,$4,now()) ON CONFLICT(invite_token,user_id) DO NOTHING',[signupId,t,calendar.id,user.id]);
  return {id:calendar.id};
 });broadcast(result.id,'members');return json(result);
 }
  const importGoogle=p.match(/^\/api\/google-calendar\/import$/);
  if(importGoogle && req.method==='POST'){
   const b=await body(req);
   const calendarName=typeof b.calendarName==='string'?b.calendarName.trim():'';
   if(!validText(calendarName,50))fail(400,'새 캘린더 이름을 1~50자로 입력해 주세요.');
   if(b.shareAcknowledged!==true)fail(400,'새 캘린더의 공유 안내를 확인해 주세요.');
   const range=b.range||'3';
   if(!['all','1y','6','3','1'].includes(range))fail(400,'가져올 기간을 확인해 주세요.');
   const generation=(await one('SELECT google_calendar_generation FROM users WHERE id=$1',user.id))?.google_calendar_generation;
   const googleToken=await getValidGoogleAccessToken(user.id);
   if(!googleToken)fail(400,'구글 계정이 연동되어 있지 않거나 구글 캘린더 권한이 없습니다. 마이페이지에서 구글 계정을 연동해 주세요.');
   let timeMin=null, timeMax=null;
   if(range==='all'){
    timeMax=new Date();timeMax.setFullYear(timeMax.getFullYear()+2);
   }else if(range==='1y'){
    timeMin=new Date();timeMin.setFullYear(timeMin.getFullYear()-1);
    timeMax=new Date();timeMax.setFullYear(timeMax.getFullYear()+1);
   }else{
    const months=Number(range);
    timeMin=new Date();timeMin.setHours(0,0,0,0);timeMin.setMonth(timeMin.getMonth()-1);
    timeMax=new Date();timeMax.setMonth(timeMax.getMonth()+months);
   }
   const items=[];
   let pageToken=null,pageCount=0;
   do{
    const gUrl=new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
    if(timeMin)gUrl.searchParams.set('timeMin',timeMin.toISOString());
    if(timeMax)gUrl.searchParams.set('timeMax',timeMax.toISOString());
    gUrl.searchParams.set('singleEvents','true');gUrl.searchParams.set('maxResults','250');gUrl.searchParams.set('orderBy','startTime');
    if(pageToken)gUrl.searchParams.set('pageToken',pageToken);
    const gRes=await fetch(gUrl.href,{headers:{Authorization:`Bearer ${googleToken}`},signal:AbortSignal.timeout(20000)});
    if(!gRes.ok){
     if(gRes.status===401||gRes.status===403){await clearGoogleCalendar(user.id);fail(400,'구글 캘린더 권한을 다시 연결해 주세요.');}
     fail(502,`구글 캘린더 연동 실패 (${gRes.status}): 다시 구글 계정을 연동해 주세요.`);
    }
    const gData=await gRes.json();
    if(Array.isArray(gData.items))items.push(...gData.items);
    pageToken=gData.nextPageToken||null;pageCount++;
   }while(pageToken&&pageCount<10);
   const importRows=[];
   for(const item of items){
    if(item.status==='cancelled')continue;
    const title=(item.summary||'').trim().slice(0,100)||'(제목 없음)';
    if(item.start?.date){
     const sDate=item.start.date;
     let eDate=item.end?.date||sDate;
     if(!isValidDateString(sDate))continue;
     if(!isValidDateString(eDate)||eDate<=sDate)eDate=addDaysToDateString(sDate,1);
     importRows.push({title,start:`${sDate}T00:00`,end:`${eDate}T00:00`,startAt:null,endAt:null,startDate:sDate,endDate:eDate,allDay:true,notes:(item.description||'').slice(0,2000)});
    }else if(item.start?.dateTime){
     const sDate=new Date(item.start.dateTime);
     let eDate=new Date(item.end?.dateTime||item.start.dateTime);
     if(!Number.isFinite(sDate.getTime()))continue;
     if(!Number.isFinite(eDate.getTime())||eDate<=sDate)eDate=new Date(sDate.getTime()+3600_000);
     const startAt=sDate.toISOString(),endAt=eDate.toISOString();
     importRows.push({title,start:startAt,end:endAt,startAt,endAt,startDate:null,endDate:null,allDay:false,notes:(item.description||'').slice(0,2000)});
    }
   }
   const calendarId=randomUUID(),slug=randomBytes(8).toString('hex');
   await transaction(async client=>{
    const active=(await client.query('SELECT google_calendar_generation FROM users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
    if(!active||active.google_calendar_generation!==generation)fail(400,'구글 캘린더 권한을 다시 연결해 주세요.');
    await client.query('INSERT INTO calendars(id,name,owner,slug) VALUES($1,$2,$3,$4)',[calendarId,calendarName,user.id,slug]);
    await client.query("UPDATE calendars SET source_provider='google' WHERE id=$1",[calendarId]);
    await client.query('INSERT INTO members(calendar_id,user_id,role) VALUES($1,$2,$3)',[calendarId,user.id,'owner']);
    for(const event of importRows){
     await client.query('INSERT INTO events(id,calendar_id,title,start,"end",start_at,end_at,start_date,end_date,color,notes,category,all_day) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)',[randomUUID(),calendarId,event.title,event.start,event.end,event.startAt,event.endAt,event.startDate,event.endDate,'blue',event.notes,'구글',event.allDay]);
    }
   });
   broadcast(calendarId);
   return json({ok:true,id:calendarId,slug,calendarName,imported:importRows.length,total:items.length},201);
  }
  const calDel=p.match(/^\/api\/calendars\/([\w-]+)$/);
  if(calDel && req.method==='DELETE'){
   const ident=calDel[1];
   const m=await member(ident,user);
   const id=m.id,role=m.role;
   if(role!=='owner')fail(403,'관리자만 캘린더를 삭제할 수 있습니다.');
   await transaction(async client=>{
    const currentMember=(await client.query("SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2 FOR UPDATE",[id,user.id])).rows[0];
    if(!currentMember||currentMember.role!=='owner')fail(403,'관리자만 캘린더를 삭제할 수 있습니다.');
    await client.query('DELETE FROM calendars WHERE id=$1',[id]);
   });
   for(const [cid,c] of clients){
    if(c.calendar===id){
     clients.delete(cid);
     c.res.write('event: access-revoked\ndata: {}\n\n');
     c.res.end();
    }
   }
   return json({ok:true});
  }
 const shareLinksRoute=p.match(/^\/api\/calendars\/([\w-]+)\/share-links(?:\/([\w-]+)(?:\/(revoke))?)?$/);
 if(shareLinksRoute){
  const [,ident,linkId,action]=shareLinksRoute;
  const common={one,all,run,transaction,ident,userId:user.id,origin};
  if(!linkId&&req.method==='GET')return json(await listShareLinks(common));
  if(!linkId&&req.method==='POST'){const input=await body(req);return json(await createShareLink({...common,input}),201);}
  if(linkId&&action==='revoke'&&req.method==='POST'){const link=await revokeShareLink({...common,linkId});shareStreams.closeLink(linkId);return json(link);}
  if(linkId&&!action&&req.method==='PATCH'){const input=await body(req);const link=await updateShareLink({...common,linkId,input});shareStreams.closeLink(linkId);return json(link);}
  if(linkId&&!action&&req.method==='DELETE'){const result=await deleteShareLink({...common,linkId});shareStreams.closeLink(linkId);return json(result);}
  fail(404,'경로를 찾을 수 없습니다.');
 }
 const route=p.match(/^\/api\/calendars\/([\w-]+)\/(events|monthly-items|stream|invites|details|settings|members|access|administrator|notes|month-notes|activities|polls|ical-feed|tasks|wiki-posts)(?:\/([\w-]+))?$/);
 if(!route)fail(404,'경로를 찾을 수 없습니다.');const [,ident,kind,eventId]=route;const m=await member(ident,user);const id=m.id,role=m.role;
 if(kind==='wiki-posts')return handleWikiPosts({req,res,url,calendarId:id,postId:eventId,user,all,transaction,body,json,fail,broadcast});
 if(kind==='tasks'){
  if(req.method==='GET'){
   const readOnlyRow=await one("SELECT 1 FROM calendars c WHERE c.id=$1 AND (c.source_provider='google' OR EXISTS(SELECT 1 FROM external_calendars ec WHERE ec.calendar_id=c.id AND (ec.is_read_only OR ec.sync_direction='read_only')))",id);
   const data=await listTaskBoardCards({all,calendarId:id});
   return json({...data,readOnly:role==='viewer'||Boolean(readOnlyRow)});
  }
  await writeAccess(id,user);
  if(req.method==='POST'&&eventId==='reorder'){
   const b=await body(req);
   const saved=await reorderTaskBoardCards({transaction,calendarId:id,userId:user.id,status:b.status,orderedIds:b.orderedIds,movedId:b.movedId});
   broadcast(id,'tasks');if(saved.event_synced)broadcast(id);
   return json(saved);
  }
  if(req.method==='POST'&&!eventId){
   const b=await body(req);
   let created=await createTaskBoardCard({one,calendarId:id,userId:user.id,payload:b});
   created=await applyTaskMentions({all,one,run,calendarId:id,card:created,sender:user,clients,sendPush:sendPushToUser});
   broadcast(id,'tasks');
   return json(created,201);
  }
  if(req.method==='PUT'&&eventId){
   const b=await body(req);
   let updated=await updateTaskBoardCard({one,calendarId:id,taskId:eventId,userId:user.id,payload:b});
   updated=await applyTaskMentions({all,one,run,calendarId:id,card:updated,sender:user,clients,sendPush:sendPushToUser});
   broadcast(id,'tasks');if(updated.event_synced)broadcast(id);
   return json(updated);
  }
  if(req.method==='DELETE'&&eventId){
   const deleted=await deleteTaskBoardCard({run,calendarId:id,taskId:eventId});
   broadcast(id,'tasks');
   return json(deleted);
  }
  fail(405,'허용되지 않은 요청입니다.');
 }
 if(kind==='monthly-items'){
  const validMonth=value=>typeof value==='string'&&/^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(value);
  if(req.method==='GET'){
   const month=url.searchParams.get('month');
   if(month!==null&&!validMonth(month))fail(400,'해당 월을 확인해 주세요.');
   if(eventId){const item=await one('SELECT * FROM monthly_items WHERE calendar_id=$1 AND id=$2',id,eventId);if(!item)fail(404,'월간 항목을 찾을 수 없습니다.');return json(item);}
   return json(month===null?await all('SELECT * FROM monthly_items WHERE calendar_id=$1 ORDER BY month,created_at,id',id):await all('SELECT * FROM monthly_items WHERE calendar_id=$1 AND month=$2 ORDER BY created_at,id',id,month));
  }
  if(!['POST','PUT','PATCH','DELETE'].includes(req.method))fail(405,'허용되지 않은 요청입니다.');
  if((req.method==='POST')===Boolean(eventId))fail(400,'잘못된 월간 항목 요청입니다.');
  await writeAccess(id,user);
  const b=await body(req);
  if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'잘못된 월간 항목 요청입니다.');
  if(eventId&&(!Number.isInteger(b.version)||b.version<1))fail(400,'월간 항목 버전을 확인해 주세요.');
  const saved=await transaction(async client=>{
   // Keep membership and calendar permissions stable for the entire write.
   const access=(await client.query("SELECT m.role,c.source_provider FROM members m JOIN calendars c ON c.id=m.calendar_id WHERE m.calendar_id=$1 AND m.user_id=$2 AND c.status='ACTIVE' FOR SHARE OF m,c",[id,user.id])).rows[0];
   const external=(await client.query("SELECT 1 FROM external_calendars WHERE calendar_id=$1 AND (is_read_only OR sync_direction='read_only')",[id])).rows[0];
   if(!access||access.role==='viewer'||access.source_provider==='google'||external)fail(403,'월간 항목을 수정할 권한이 없습니다.');
   let existing;
   if(eventId){
    existing=(await client.query('SELECT * FROM monthly_items WHERE calendar_id=$1 AND id=$2 FOR UPDATE',[id,eventId])).rows[0];
    if(!existing)fail(404,'월간 항목을 찾을 수 없습니다.');
    if(existing.version!==b.version)fail(409,'다른 사람이 월간 항목을 변경했어요. 다시 열어 확인해 주세요.');
   }
   if(req.method==='DELETE'){await client.query('DELETE FROM monthly_items WHERE calendar_id=$1 AND id=$2',[id,eventId]);return {ok:true};}
   if(req.method==='PATCH'){
    if(!existing.is_todo||typeof b.completed!=='boolean')fail(400,'To Do만 완료 체크할 수 있어요.');
    return (await client.query('UPDATE monthly_items SET completed=$1,version=version+1,updated_at=now() WHERE calendar_id=$2 AND id=$3 RETURNING *',[b.completed,id,eventId])).rows[0];
   }
   if(!validMonth(b.month)||!validText(b.title)||typeof b.notes!=='string'||b.notes.length>2000||typeof b.is_todo!=='boolean')fail(400,'제목, 해당 월과 메모를 확인해 주세요.');
   const completed=b.is_todo&&Boolean(existing?.is_todo&&existing.completed);
   if(existing)return (await client.query('UPDATE monthly_items SET month=$1,title=$2,notes=$3,is_todo=$4,completed=$5,version=version+1,updated_at=now() WHERE calendar_id=$6 AND id=$7 RETURNING *',[b.month,b.title.trim(),b.notes,b.is_todo,completed,id,eventId])).rows[0];
   return (await client.query('INSERT INTO monthly_items(id,calendar_id,month,title,notes,is_todo) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[randomUUID(),id,b.month,b.title.trim(),b.notes,b.is_todo])).rows[0];
  });
  broadcast(id);return json(saved,req.method==='POST'?201:200);
 }
 if(kind==='notes'&&req.method==='GET')return json(await all('SELECT date,content,version FROM calendar_notes WHERE calendar_id=$1 ORDER BY date',id));
 if(kind==='notes'&&req.method==='PUT'){
 if(!eventId||!isValidLocalDateTime(`${eventId}T00:00`))fail(400,'메모 날짜를 확인해 주세요.');
 const b=await body(req);if(typeof b.content!=='string'||b.content.length>5000||!Number.isInteger(b.version)||b.version<0)fail(400,'메모는 최대 5,000자로 입력해 주세요.');
 const content=b.content.trim();
 const result=await transaction(async client=>{
  await client.query('SELECT id FROM calendars WHERE id=$1 FOR UPDATE',[id]);
  const membership=(await client.query('SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2',[id,user.id])).rows[0];
  if(!membership||membership.role==='viewer')fail(403,'메모를 수정할 권한이 없습니다.');
  const existing=(await client.query('SELECT version FROM calendar_notes WHERE calendar_id=$1 AND date=$2',[id,eventId])).rows[0];
  if((existing?.version||0)!==b.version)fail(409,'다른 사람이 메모를 변경했어요. 취소를 눌러 최신 내용을 확인한 후 다시 수정해 주세요.');
  if(!content&&!existing)return {date:eventId,content:'',version:0};
  const saved=(await client.query('INSERT INTO calendar_notes(calendar_id,date,content,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT(calendar_id,date) DO UPDATE SET content=excluded.content,version=calendar_notes.version+1,updated_by=excluded.updated_by,updated_at=now() RETURNING date,content,version',[id,eventId,content,user.id])).rows[0];
  return saved;
 });broadcast(id,'notes');return json(result);
 }
 if(kind==='month-notes'&&req.method==='GET')return json(await all('SELECT month,content,version FROM calendar_month_notes WHERE calendar_id=$1 ORDER BY month',id));
 if(kind==='month-notes'&&req.method==='PUT'){
 if(!eventId||!/^\d{4}-(0[1-9]|1[0-2])$/.test(eventId))fail(400,'해당 월을 확인해 주세요.');
 const b=await body(req);if(typeof b.content!=='string'||b.content.length>5000||!Number.isInteger(b.version)||b.version<0)fail(400,'메모는 최대 5,000자로 입력해 주세요.');
 const content=b.content.trim();
 const result=await transaction(async client=>{
  await client.query('SELECT id FROM calendars WHERE id=$1 FOR UPDATE',[id]);
  const membership=(await client.query('SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2',[id,user.id])).rows[0];
  if(!membership||membership.role==='viewer')fail(403,'메모를 수정할 권한이 없습니다.');
  const existing=(await client.query('SELECT version FROM calendar_month_notes WHERE calendar_id=$1 AND month=$2',[id,eventId])).rows[0];
  if((existing?.version||0)!==b.version)fail(409,'다른 사람이 메모를 변경했어요. 취소를 눌러 최신 내용을 확인한 후 다시 수정해 주세요.');
  if(!content&&!existing)return {month:eventId,content:'',version:0};
  const saved=(await client.query('INSERT INTO calendar_month_notes(calendar_id,month,content,updated_by) VALUES($1,$2,$3,$4) ON CONFLICT(calendar_id,month) DO UPDATE SET content=excluded.content,version=calendar_month_notes.version+1,updated_by=excluded.updated_by,updated_at=now() RETURNING month,content,version',[id,eventId,content,user.id])).rows[0];
  return saved;
 });broadcast(id,'month-notes');return json(result);
 }
 if(kind==='access'&&req.method==='GET')return json({ok:true,role});
 if(kind==='administrator'&&req.method==='PUT'){
 if(role!=='owner')fail(403,'관리자만 관리자를 지정할 수 있습니다.');
 const b=await body(req);if(typeof b.user_id!=='string'||b.user_id===user.id)fail(400,'관리자로 지정할 참여자를 선택해 주세요.');
 await transferCalendarOwnership({transaction,actorId:user.id,calendarId:id,targetUserId:b.user_id});
 for(const c of clients.values())if(c.calendar===id&&c.user.id===b.user_id)c.role='owner';else if(c.calendar===id&&c.user.id===user.id)c.role='editor';
 broadcast(id,'presence');broadcast(id,'calendar');broadcast(id,'members');return json({ok:true});
 }
 if(kind==='stream'&&req.method==='DELETE'){
 if(role!=='owner')fail(403,'관리자만 접속 세션을 종료할 수 있습니다.');
 const target=clients.get(eventId);if(!target||target.calendar!==id)fail(404,'이미 종료된 접속 세션입니다.');
 if(target.session===hash(cookies.session))fail(400,'현재 사용 중인 세션은 로그아웃으로 종료해 주세요.');
 await transaction(async client=>{
  const currentMember=(await client.query("SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2 FOR UPDATE",[id,user.id])).rows[0];
  if(!currentMember||currentMember.role!=='owner')fail(403,'관리자만 접속 세션을 종료할 수 있습니다.');
  await client.query('DELETE FROM sessions WHERE token=$1',[target.session]);
 });
 const affected=new Set();
 for(const [cid,c] of clients)if(c.session===target.session){clients.delete(cid);affected.add(c.calendar);c.res.write('event: session-ended\ndata: {}\n\n');c.res.end();}
 for(const calendarId of affected)broadcast(calendarId,'presence');return json({ok:true});
 }
 if(kind==='details'&&req.method==='GET'){
 const calendar=await one('SELECT id,name,color,slug FROM calendars WHERE id=$1',id);
 const isGoogle=(await one("SELECT 1 FROM events WHERE calendar_id=$1 AND category='구글' LIMIT 1",id))!==undefined || Boolean(calendar?.name?.includes('Google') || calendar?.name?.includes('구글'));
 const isICloud=(await one("SELECT 1 FROM external_calendars WHERE calendar_id=$1 UNION SELECT 1 FROM events WHERE calendar_id=$1 AND category='iCloud' LIMIT 1",id).catch(()=>null))!==undefined || Boolean(calendar?.name?.includes('iCloud'));
 const members=await calendarMembers(id);
 const eligibility=await calendarOwnerEligibility(id);
 for(const person of members)Object.assign(person,eligibility.byUser.get(person.id)||{workspace_role:null,can_own:!eligibility.team});
 for(const person of members)person.sessions=[...clients.values()].filter(c=>c.calendar===id&&c.user.id===person.id).length;
 const invites=role==='owner'?await (async()=>{
  const inviteRows=await all('SELECT token AS id,role,expires,created_at,raw_token FROM invites WHERE calendar_id=$1 AND expires>$2 ORDER BY created_at DESC,token',id,Date.now());
  const signups=await all('SELECT s.invite_token, s.user_id, u.name AS user_name, s.joined_at FROM invite_signups s JOIN users u ON u.id=s.user_id WHERE s.calendar_id=$1 ORDER BY s.joined_at ASC',id);
  const signupsByInvite=new Map();
  for(const s of signups){
   if(!signupsByInvite.has(s.invite_token))signupsByInvite.set(s.invite_token,[]);
   signupsByInvite.get(s.invite_token).push({id:s.user_id,name:s.user_name,joined_at:s.joined_at});
  }
  return inviteRows.map(inv=>({
   id:inv.id,
   role:inv.role,
   expires:inv.expires,
   created_at:inv.created_at,
   url:inv.raw_token?`${origin}/invite/${inv.raw_token}`:null,
   signups:signupsByInvite.get(inv.id)||[]
  }));
 })():[];
 return json({calendar:{...calendar,is_google:Boolean(isGoogle),is_icloud:Boolean(isICloud),in_team_workspace:eligibility.team},role,members,invites});
 }
 if(kind==='settings'&&req.method==='PUT'){
 if(role!=='owner')fail(403,'관리자만 캘린더를 수정할 수 있습니다.');const b=await body(req);
 if(!validText(b.name,50)||!EVENT_COLORS.includes(b.color))fail(400,'캘린더 이름과 색상을 확인해 주세요.');
 await administratorTask(id,user,client=>client.query('UPDATE calendars SET name=$1,color=$2,updated_at=now() WHERE id=$3',[b.name.trim(),b.color,id]));
 broadcast(id,'calendar');return json({ok:true});
 }
 if(kind==='members'&&req.method==='GET')return json(await calendarMembers(id));
 if(kind==='members'&&req.method==='DELETE'){
 if(role!=='owner')fail(403,'관리자만 참여자를 내보낼 수 있습니다.');const b=await body(req);
 if(typeof b.user_id!=='string'||b.user_id===user.id)fail(400,'관리자는 내보낼 수 없습니다.');
 await transaction(async client=>{
  const currentMember=(await client.query("SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2 FOR UPDATE",[id,user.id])).rows[0];
  if(!currentMember||currentMember.role!=='owner')fail(403,'관리자만 참여자를 내보낼 수 있습니다.');
  const target=(await client.query('SELECT role FROM members WHERE calendar_id=$1 AND user_id=$2 FOR UPDATE',[id,b.user_id])).rows[0];
  if(!target)fail(404,'이미 참여가 해제된 사람입니다.');if(target.role==='owner')fail(400,'관리자는 내보낼 수 없습니다.');
  await client.query('DELETE FROM members WHERE calendar_id=$1 AND user_id=$2',[id,b.user_id]);
  await client.query('INSERT INTO removed_members VALUES($1,$2,$3) ON CONFLICT(calendar_id,user_id) DO UPDATE SET removed_at=excluded.removed_at',[id,b.user_id,Date.now()]);
 });
 for(const [cid,c] of clients)if(c.calendar===id&&c.user.id===b.user_id){clients.delete(cid);c.res.write('event: access-revoked\ndata: {}\n\n');c.res.end();}
 broadcast(id,'presence');broadcast(id,'members');broadcast(id);return json({ok:true});
 }
 if(kind==='stream'&&req.method==='GET'){
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache','Connection':'keep-alive','X-Accel-Buffering':'no'});const cid=randomUUID();clients.set(cid,{id:cid,calendar:id,user,role,session:hash(cookies.session),res,joined:new Date().toISOString()});res.write('event: change\ndata: {}\n\n');broadcast(id,'presence');let checking=false,lastChecked=Date.now();
 const close=()=>{clearInterval(timer);clients.delete(cid);broadcast(id,'presence');};
 const timer=setInterval(async()=>{if(checking)return;if(Date.now()-lastChecked<60000){res.write(': heartbeat\n\n');return;}checking=true;lastChecked=Date.now();try{
 const active=await one("SELECT s.token FROM sessions s JOIN users u ON u.id=s.user_id JOIN members m ON m.user_id=u.id JOIN calendars c ON c.id=m.calendar_id WHERE s.token=$1 AND s.expires>$2 AND m.calendar_id=$3 AND u.status='ACTIVE' AND c.status='ACTIVE'",hash(cookies.session),Date.now(),id);
 if(!active){res.write('event: access-revoked\ndata: {}\n\n');close();res.end();return;}
 res.write(': heartbeat\n\n');
 }catch{close();res.end();}finally{checking=false;}},15000);
 timer.unref?.();
 res.on('close',close);req.on('close',close);return;
 }
 if(kind==='invites' && req.method==='POST'){if(role!=='owner')fail(403,'캘린더 관리자만 초대할 수 있습니다.');const b=await body(req);const t=token(),inviteRole=b.role==='viewer'?'viewer':'editor',expires=Date.now()+604800000;await administratorTask(id,user,client=>client.query('INSERT INTO invites(token,calendar_id,role,expires,raw_token) VALUES($1,$2,$3,$4,$5)',[hash(t),id,inviteRole,expires,t]));broadcast(id,'members');return json({url:`${origin}/invite/${t}`,token:t,role:inviteRole,expires});}
 if(kind==='invites' && req.method==='DELETE'){if(role!=='owner')fail(403,'관리자만 초대를 취소할 수 있습니다.');await administratorTask(id,user,client=>eventId?client.query('DELETE FROM invites WHERE calendar_id=$1 AND token=$2',[id,eventId]):client.query('DELETE FROM invites WHERE calendar_id=$1',[id]));broadcast(id,'members');return json({ok:true});}
 if(kind==='ical-feed'){
  if(req.method==='GET'){
   if(role!=='owner')return json({url:null,webcalUrl:null});
   return json(await getCalendarIcalFeed({one,origin,calendarId:id}));
  }
  if(req.method==='POST'){
   if(role!=='owner')fail(403,'캘린더 관리자만 구독 링크를 발급할 수 있습니다.');
   return json(await rotateCalendarIcalFeed({run,origin,calendarId:id,userId:user.id}),201);
  }
  if(req.method==='DELETE'){
   if(role!=='owner')fail(403,'캘린더 관리자만 구독 링크를 해제할 수 있습니다.');
   return json(await revokeCalendarIcalFeed({run,calendarId:id}));
  }
 }
 if(kind==='activities'&&req.method==='GET'){
  const memberCountRow=await one('SELECT count(*)::int AS cnt FROM members WHERE calendar_id=$1',id);
  const rows=await all('SELECT id, event_id, actor_name, action, summary, created_at FROM calendar_activities WHERE calendar_id=$1 ORDER BY created_at DESC LIMIT 20',id).catch(()=>[]);
  return json({memberCount:memberCountRow?.cnt||1,activities:rows});
 }
 if(kind==='polls'&&req.method==='GET'){
  const polls=await all('SELECT p.*, u.name AS creator_name FROM schedule_polls p JOIN users u ON u.id=p.creator_id WHERE p.calendar_id=$1 ORDER BY p.created_at DESC LIMIT 20',id);
  const pollIds=polls.map(pl=>pl.id);
  const opts=pollIds.length?await all('SELECT * FROM schedule_poll_options WHERE poll_id=ANY($1::text[]) ORDER BY start_time ASC',pollIds):[];
  const votes=pollIds.length?await all('SELECT * FROM schedule_poll_votes WHERE poll_id=ANY($1::text[]) ORDER BY created_at ASC',pollIds):[];
  return json(polls.map(pl=>({
   ...pl,
   url:`${origin}/poll/${pl.token}`,
   options:opts.filter(o=>o.poll_id===pl.id).map(o=>{
    const ov=votes.filter(v=>v.option_id===o.id);
    return {...o,yesCount:ov.filter(v=>v.availability==='yes').length,maybeCount:ov.filter(v=>v.availability==='maybe').length,voters:ov.map(v=>({name:v.voter_name,availability:v.availability}))};
   })
  })));
 }
 if(kind==='polls'&&req.method==='POST'){
  await writeAccess(id,user);
  const b=await body(req);
  const title=typeof b.title==='string'?b.title.trim():'';
  if(!validText(title,100))fail(400,'약속 제목을 입력해 주세요.');
  const location=typeof b.location==='string'?b.location.replace(/[\x00-\x1f\x7f]/g,'').trim().slice(0,200):'';
  const rawOptions=Array.isArray(b.options)?b.options:[];
  if(rawOptions.length<2||rawOptions.length>5)fail(400,'후보 시간은 2~5개 입력해 주세요.');
  const cleanOptions=[];
  for(const o of rawOptions){
   const s=String(o?.start_time||'').trim(), e=String(o?.end_time||'').trim();
   if(!isValidLocalDateTime(s)||!isValidLocalDateTime(e)||e<=s)fail(400,'후보 시작·종료 시간을 확인해 주세요.');
   cleanOptions.push({id:randomUUID(),start_time:s,end_time:e});
  }
  const pollId=randomUUID(), pollToken=randomBytes(8).toString('base64url');
  const expiresAt=new Date(Date.now()+14*86400_000);
  await transaction(async client=>{
   await client.query('INSERT INTO schedule_polls(id,calendar_id,creator_id,title,location,token,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[pollId,id,user.id,title,location,pollToken,expiresAt]);
   for(const o of cleanOptions){
    await client.query('INSERT INTO schedule_poll_options(id,poll_id,start_time,end_time) VALUES($1,$2,$3,$4)',[o.id,pollId,o.start_time,o.end_time]);
   }
  });
  return json({id:pollId,token:pollToken,url:`${origin}/poll/${pollToken}`,title,location,options:cleanOptions},201);
 }
 if(kind==='events' && req.method==='GET'){
  const displayTz=resolveTimeZone({userTimeZone:user.timezone,workspaceTimeZone:m.workspace_timezone});
  const rows=await all(`SELECT e.*, to_char(e.start_date,'YYYY-MM-DD') AS start_date, to_char(e.end_date,'YYYY-MM-DD') AS end_date, j.event_id IS NOT NULL AS sync_pending, j.last_error AS sync_error FROM events e LEFT JOIN calendar_move_jobs j ON j.event_id=e.id WHERE e.calendar_id=$1 ORDER BY COALESCE(e.start_date,(e.start_at AT TIME ZONE $2)::date), e.sort_order ASC NULLS LAST, COALESCE(e.start_at,(e.start_date::timestamp AT TIME ZONE $2)), e.id`,id,displayTz);
  // Amounts are only for people who can edit this calendar, and never for connected AI apps.
  const money=role==='viewer'||req[INTERNAL_USER]?new Map():await loadCalendarMoney({all},id);
  return json(rows.map(ev=>({...projectEventToTimeZone(ev,displayTz),...(money.has(ev.id)?{money:money.get(ev.id)}:{})})));
 }
 if(kind==='events' && eventId==='reorder' && req.method==='PUT'){
  await writeAccess(id,user);
  const b=await body(req);
  let entries=[];
  if(Array.isArray(b.items)){
   for(const item of b.items){
    const itemId=typeof item?.id==='string'?item.id.trim():'';
    const rawOrder=item?.sort_order??item?.sortOrder;
    if(!itemId||!Number.isInteger(rawOrder))fail(400,'정렬할 일정 목록을 확인해 주세요.');
    entries.push({id:itemId,sortOrder:rawOrder});
   }
  }else if(Array.isArray(b.eventIds)){
   for(let idx=0;idx<b.eventIds.length;idx++){
    const itemId=typeof b.eventIds[idx]==='string'?b.eventIds[idx].trim():'';
    if(!itemId)fail(400,'정렬할 일정 목록을 확인해 주세요.');
    entries.push({id:itemId,sortOrder:idx});
   }
  }else{
   fail(400,'정렬할 일정 목록을 확인해 주세요.');
  }
  if(!entries.length||entries.length>500)fail(400,'정렬할 일정 목록을 확인해 주세요.');
  const ids=entries.map(e=>e.id);
  if(new Set(ids).size!==ids.length)fail(400,'중복된 일정 ID가 포함되어 있습니다.');
  await transaction(async client=>{
   const found=(await client.query('SELECT id FROM events WHERE calendar_id=$1 AND id = ANY($2::text[]) FOR UPDATE',[id,ids])).rows;
   if(found.length!==ids.length)fail(403,'해당 캘린더에 속하지 않은 일정은 순서를 변경할 수 없습니다.');
   const pending=(await client.query('SELECT 1 FROM calendar_move_jobs WHERE event_id = ANY($1::text[]) LIMIT 1',[ids])).rows[0];
   if(pending)fail(409,'동기화 중인 일정은 순서를 변경할 수 없습니다.');
   for(const entry of entries){
    await client.query('UPDATE events SET sort_order=$1 WHERE id=$2 AND calendar_id=$3',[entry.sortOrder,entry.id,id]);
   }
  });
  broadcast(id);
  return json({ok:true,updated:entries.length});
 }
 if(kind==='events' && ['POST','PUT','DELETE'].includes(req.method)){
 await writeAccess(id,user);const b=await body(req);
 let existing;
 if(eventId&&await one('SELECT 1 FROM calendar_move_jobs WHERE event_id=$1',eventId))fail(409,'이 일정의 iCloud 이동을 동기화 중입니다. 잠시 후 다시 시도해 주세요.');
 if(eventId){existing=await one(`SELECT *, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date FROM events WHERE id=$1 AND calendar_id=$2`,eventId,id);if(!existing)fail(404,'일정을 찾을 수 없습니다.');if(b.version!==existing.version)fail(409,'다른 사람이 일정을 변경했습니다. 최신 일정을 확인한 뒤 다시 저장해 주세요.');}
 if(req.method==='DELETE'){if(!eventId)fail(400,'일정 ID가 필요합니다.');if(b.series_scope==='future'&&existing?.series_id){if(existing.all_day){await run('DELETE FROM events WHERE calendar_id=$1 AND series_id=$2 AND start_date>=$3::date',id,existing.series_id,existing.start_date);}else{await run('DELETE FROM events WHERE calendar_id=$1 AND series_id=$2 AND start_at>=$3::timestamptz',id,existing.series_id,existing.start_at);}}else{const result=await run('DELETE FROM events WHERE id=$1 AND calendar_id=$2 AND version=$3',eventId,id,b.version);if(!result.rowCount)fail(409,'일정이 변경되었습니다. 다시 확인해 주세요.');}syncEngine.pushLocalEventToExternal(eventId,'delete',{calendarId:id}).catch(e=>console.warn('Two-way sync delete failed:',e.message));if(existing?.is_todo)broadcast(id,'tasks');recordCalendarActivity(run,{calendarId:id,eventId,actorId:user.id,actorName:user.name,action:'delete',summary:`'${existing?.title||''}' 일정을 삭제했어요.`});notifyCalendarActivity({all,run},{calendarId:id,calendarName:m.name,actorUserId:user.id,actorName:user.name,action:'delete',eventTitle:existing?.title||''}).catch(e=>console.warn('Activity push failed:',e.message));}
 else{
 if((req.method==='PUT')!==Boolean(eventId))fail(400,'잘못된 일정 요청입니다.');
 if(b.timezone!==undefined&&b.timezone!==null&&b.timezone!==''&&!isValidTimeZone(b.timezone))fail(400,'올바른 시간대를 선택해 주세요.');
 const eventTz=resolveTimeZone({userTimeZone:b.timezone||user.timezone,workspaceTimeZone:m.workspace_timezone});
 const money=req[INTERNAL_USER]?undefined:parseEventMoney(b.money);
 const category=typeof b.category==='string'?b.category.trim():'';
 const location=typeof b.location==='string'?b.location.replace(/[\x00-\x1f\x7f]/g,'').trim():(existing?.location||'');
 if(location.length>200)fail(400,'장소는 최대 200자까지 입력할 수 있습니다.');
 if(b.all_day!==undefined && typeof b.all_day!=='boolean')fail(400,'하루 종일 옵션을 확인해 주세요.');
 const allDay=b.all_day??existing?.all_day??false;
  const isTodo=b.is_todo!==undefined?Boolean(b.is_todo):(existing?.is_todo??false);
  const completed=b.completed!==undefined?Boolean(b.completed):(existing?.completed??false);
  const isDday=b.is_dday!==undefined?Boolean(b.is_dday):(existing?.is_dday??false);
  const isCancelled=b.is_cancelled!==undefined?Boolean(b.is_cancelled):(existing?.is_cancelled??false);
 const reminderEnabled=b.reminder_enabled!==undefined?Boolean(b.reminder_enabled):(existing?.reminder_enabled??false);
 const reminderMinutes=Number(b.reminder_minutes??existing?.reminder_minutes??10);
 if(!([10,30,1440].includes(reminderMinutes)||(reminderMinutes>=60&&reminderMinutes<=1380&&reminderMinutes%60===0)))fail(400,'알림 시점을 확인해 주세요.');
 let parsedRange;
 if(allDay){
  const rawS=b.start_date??b.start,rawE=b.end_date??b.end;
  if(typeof rawS!=='string'||typeof rawE!=='string')fail(400,'하루 종일 일정은 날짜 기준으로 저장해 주세요.');
  if((rawS.includes('T')&&!rawS.endsWith('T00:00'))||(rawE.includes('T')&&!rawE.endsWith('T00:00')))fail(400,'하루 종일 일정은 날짜 기준으로 저장해 주세요.');
  const sDate=rawS.slice(0,10),eDate=rawE.slice(0,10);
  if(!isValidDateString(sDate)||!isValidDateString(eDate)||eDate<=sDate)fail(400,'제목, 시작·종료 시간과 메모를 확인해 주세요.');
  parsedRange={allDay:true,startAt:null,endAt:null,startDate:sDate,endDate:eDate,start:`${sDate}T00:00`,end:`${eDate}T00:00`};
 }else{
  const rawS=b.start_at??b.start,rawE=b.end_at??b.end;
  if(typeof rawS!=='string'||typeof rawE!=='string')fail(400,'제목, 시작·종료 시간과 메모를 확인해 주세요.');
  let sUtc,eUtc;
  try{sUtc=parseToUtcDate(rawS,eventTz);eUtc=parseToUtcDate(rawE,eventTz);}catch{fail(400,'제목, 시작·종료 시간과 메모를 확인해 주세요.');}
  if(eUtc<=sUtc)fail(400,'제목, 시작·종료 시간과 메모를 확인해 주세요.');
  parsedRange={allDay:false,startAt:sUtc.toISOString(),endAt:eUtc.toISOString(),startDate:null,endDate:null,start:sUtc.toISOString(),end:eUtc.toISOString()};
 }
 if(!validText(b.title)||!EVENT_COLORS.includes(b.color)||typeof b.notes!=='string'||b.notes.length>2000||category.length>50)fail(400,'제목, 시작·종료 시간과 메모를 확인해 주세요.');
 const count = typeof b.repeat_count !== 'undefined' ? (typeof b.repeat_count === 'number' ? b.repeat_count : Number(b.repeat_count)) : (typeof b.repeat_weeks !== 'undefined' ? (typeof b.repeat_weeks === 'number' ? b.repeat_weeks : Number.NaN) : 1);
 const frequency = b.repeat_frequency || (typeof b.repeat_weeks !== 'undefined' ? (count === 1 ? 'none' : 'weekly') : 'none');
 const calendarType = b.repeat_calendar_type === 'lunar' ? 'lunar' : 'solar';
 if(eventId && (frequency !== 'none' || count !== 1))fail(400,'반복 생성은 새 일정을 만들 때 선택해 주세요.');
 let ranges;
 if(frequency === 'none' || (count === 1 && !b.repeat_frequency)){
  ranges = [parsedRange];
 } else {
  try{
   ranges=repeatUtcEventRanges({
    startAt:parsedRange.startAt,
    endAt:parsedRange.endAt,
    startDate:parsedRange.startDate,
    endDate:parsedRange.endDate,
    allDay,
    frequency,
    calendarType,
    count,
    timeZone:eventTz
   });
  }catch(e){fail(400,e.message);}
 }
 const targetId=req.method==='PUT'&&typeof b.calendar_id==='string'?b.calendar_id:id;
 if(b.assignee_id!==undefined&&b.assignee_id!==null&&(typeof b.assignee_id!=='string'||!b.assignee_id))fail(400,'담당자는 이 캘린더의 멤버여야 합니다.');
 const assigneeId=b.assignee_id===undefined?(targetId===id?(existing?.assignee_id??null):null):b.assignee_id;
 if(targetId!==id){
  await writeAccess(targetId,user);
  const externalIds=(await all('SELECT id FROM external_calendars WHERE calendar_id=ANY($1::text[])',[id,targetId])).map(ec=>ec.id);
  const lockedMove=await syncEngine.withCalendarLocks(externalIds,async()=>{
   await transaction(async client=>{
   const roles=(await client.query("SELECT calendar_id,role FROM members WHERE user_id=$1 AND calendar_id=ANY($2::text[]) FOR UPDATE",[user.id,[id,targetId]])).rows;
   if(roles.length!==2||roles.some(m=>m.role==='viewer'))fail(403,'두 캘린더의 편집 권한이 필요합니다.');
   await lockEventAssignee(client,targetId,assigneeId);
   const locked=(await client.query('SELECT * FROM events WHERE id=$1 AND calendar_id=$2 FOR UPDATE',[eventId,id])).rows[0];
   if(!locked||locked.version!==b.version)fail(409,'일정이 변경되었습니다. 새로고침해 주세요.');
   const mapping=(await client.query('SELECT * FROM external_event_mappings WHERE local_event_id=$1 FOR UPDATE',[eventId])).rows[0];
   await client.query('INSERT INTO calendar_move_jobs(event_id,source_calendar_id,target_calendar_id,source_external_id,remote_url,remote_etag) VALUES($1,$2,$3,$4,$5,$6)',[eventId,id,targetId,mapping?.external_calendar_id||null,mapping?.external_object_url||null,mapping?.etag||null]);
   await client.query('DELETE FROM external_event_mappings WHERE local_event_id=$1',[eventId]);
   await client.query('UPDATE events SET calendar_id=$1,title=$2,start=$3,"end"=$4,start_at=$5,end_at=$6,start_date=$7,end_date=$8,color=$9,notes=$10,category=$11,all_day=$12,is_todo=$13,completed=$14,reminder_enabled=$15,reminder_minutes=$16,is_dday=$17,is_cancelled=$18,location=$19,version=version+1,assignee_id=$21 WHERE id=$20',[targetId,b.title.trim(),parsedRange.start,parsedRange.end,parsedRange.startAt,parsedRange.endAt,parsedRange.startDate,parsedRange.endDate,b.color,b.notes,category,allDay,isTodo,completed,reminderEnabled,reminderMinutes,isDday,isCancelled,location,eventId,assigneeId]);
   await saveEventMoney(client,eventId,money);
   });return true;
  });
  if(!lockedMove)fail(409,'iCloud 동기화가 진행 중입니다. 잠시 후 다시 이동해 주세요.');
  const synced=await calendarMoves.process(eventId);
  broadcast(id);broadcast(targetId);return json({ok:true,moved:true,syncPending:!synced});
 }
 if(eventId){
  await transaction(async client=>{
   if(b.assignee_id!==undefined)await lockEventAssignee(client,id,assigneeId);
   const result=await client.query('UPDATE events SET title=$1,start=$2,"end"=$3,start_at=$4,end_at=$5,start_date=$6,end_date=$7,color=$8,notes=$9,category=$10,all_day=$14,is_todo=$15,completed=$16,reminder_enabled=$17,reminder_minutes=$18,is_dday=$19,is_cancelled=$20,location=$21,updated_by=$22,version=version+1,assignee_id=$23 WHERE id=$11 AND calendar_id=$12 AND version=$13',[b.title.trim(),parsedRange.start,parsedRange.end,parsedRange.startAt,parsedRange.endAt,parsedRange.startDate,parsedRange.endDate,b.color,b.notes,category,eventId,id,b.version,allDay,isTodo,completed,reminderEnabled,reminderMinutes,isDday,isCancelled,location,user.id,assigneeId]);
   if(!result.rowCount)fail(409,'일정이 변경되었습니다. 다시 확인해 주세요.');
   if(b.series_scope==='future'&&existing.series_id){
    if(existing.all_day){
     await client.query('UPDATE events SET title=$1,color=$2,notes=$3,category=$4,is_todo=$5,is_dday=$6,is_cancelled=$7,reminder_enabled=$8,reminder_minutes=$9,location=$10,updated_by=$11,version=version+1,assignee_id=CASE WHEN $16 THEN $17 ELSE assignee_id END WHERE calendar_id=$12 AND series_id=$13 AND start_date>=$14::date AND id<>$15',[b.title.trim(),b.color,b.notes,category,isTodo,isDday,isCancelled,reminderEnabled,reminderMinutes,location,user.id,id,existing.series_id,existing.start_date,eventId,b.assignee_id!==undefined,assigneeId]);
    }else{
     await client.query('UPDATE events SET title=$1,color=$2,notes=$3,category=$4,is_todo=$5,is_dday=$6,is_cancelled=$7,reminder_enabled=$8,reminder_minutes=$9,location=$10,updated_by=$11,version=version+1,assignee_id=CASE WHEN $16 THEN $17 ELSE assignee_id END WHERE calendar_id=$12 AND series_id=$13 AND start_at>=$14::timestamptz AND id<>$15',[b.title.trim(),b.color,b.notes,category,isTodo,isDday,isCancelled,reminderEnabled,reminderMinutes,location,user.id,id,existing.series_id,existing.start_at,eventId,b.assignee_id!==undefined,assigneeId]);
    }
    await saveSeriesMoney(client,{event:existing,calendarId:id,money});
   }
   await saveEventMoney(client,eventId,money);
  });
  await syncTodoCard(eventId,user.id,existing.is_todo,eventTz);syncEngine.pushLocalEventToExternal(eventId,'update',{calendarId:id,eventData:{id:eventId,title:b.title.trim(),start:parsedRange.start,end:parsedRange.end,start_at:parsedRange.startAt,end_at:parsedRange.endAt,start_date:parsedRange.startDate,end_date:parsedRange.endDate,all_day:allDay,notes:b.notes,location,version:existing.version+1}}).catch(e=>console.warn('Two-way sync update failed:',e.message));recordCalendarActivity(run,{calendarId:id,eventId,actorId:user.id,actorName:user.name,action:'update',summary:`'${b.title.trim()}' 일정을 수정했어요.`});notifyCalendarActivity({all,run},{calendarId:id,calendarName:m.name,actorUserId:user.id,actorName:user.name,action:'update',eventTitle:b.title.trim()}).catch(e=>console.warn('Activity push failed:',e.message));
 }
 else {
  let firstNewId=null;
  const seriesId=ranges.length>1?randomUUID():null;
  const recurrenceRule=ranges.length>1?JSON.stringify({frequency,calendarType,count,timeZone:eventTz}):null;
  await transaction(async client=>{
   await lockEventAssignee(client,id,assigneeId);
   for(const range of ranges){
    const newId=randomUUID();
    if(!firstNewId)firstNewId=newId;
    await client.query('INSERT INTO events(id,calendar_id,title,start,"end",start_at,end_at,start_date,end_date,color,notes,category,all_day,is_todo,completed,reminder_enabled,reminder_minutes,is_dday,is_cancelled,location,created_by,updated_by,series_id,recurrence_rule,assignee_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$21,$22,$23::jsonb,$24)',[newId,id,b.title.trim(),range.start,range.end,range.startAt,range.endAt,range.startDate,range.endDate,b.color,b.notes,category,allDay,isTodo,completed,reminderEnabled,reminderMinutes,isDday,isCancelled,location,user.id,seriesId,recurrenceRule,assigneeId]);
    // Only the first of a new repeating series can already be paid.
    await saveEventMoney(client,newId,money&&newId!==firstNewId?{...money,settled:false}:money);
    syncEngine.pushLocalEventToExternal(newId,'create',{calendarId:id,eventData:{id:newId,title:b.title.trim(),start:range.start,end:range.end,start_at:range.startAt,end_at:range.endAt,start_date:range.startDate,end_date:range.endDate,all_day:allDay,notes:b.notes,location}}).catch(e=>console.warn('Two-way sync create failed:',e.message));
   }
  });
  if(isTodo&&ranges.length===1)await syncTodoCard(firstNewId,user.id,false,eventTz);
  recordCalendarActivity(run,{calendarId:id,eventId:firstNewId,actorId:user.id,actorName:user.name,action:'create',summary:`'${b.title.trim()}' 일정을 등록했어요.`});
  notifyCalendarActivity({all,run},{calendarId:id,calendarName:m.name,actorUserId:user.id,actorName:user.name,action:'create',eventTitle:b.title.trim()}).catch(e=>console.warn('Activity push failed:',e.message));
  broadcast(id);return json({ok:true,created:ranges.length,seriesId});
 }
 }broadcast(id);return json({ok:true});
 }fail(405,'허용되지 않은 요청입니다.');
 }
 if(!['GET','HEAD'].includes(req.method))fail(405,'허용되지 않은 요청입니다.');
 fail(404,'페이지를 찾을 수 없습니다.');
 }catch(e){console.error('ERROR:',e.status,e.message,e.stack);if(res.headersSent){res.end();return;}json({error:e.status?e.message:'요청 처리 중 오류가 발생했습니다.'},e.status||500);}
}
async function syncTodoCard(eventId,userId,wasTodo,timeZone=DEFAULT_TIMEZONE){
 try{
  const ev=await one(`SELECT *, to_char(start_date,'YYYY-MM-DD') AS start_date, to_char(end_date,'YYYY-MM-DD') AS end_date FROM events WHERE id=$1`,eventId);
  if(!ev||(!ev.is_todo&&!wasTodo))return;
  if(await syncTodoEventCard({one,run,event:ev,userId,timeZone}))broadcast(ev.calendar_id,'tasks');
 }catch(e){console.warn('To Do → Task Board sync failed:',e.message);}
}
async function fetchTodayWeatherSummary({latitude=37.5665,longitude=126.9780,date,timeZone=DEFAULT_TIMEZONE}){
 const tz=normalizeTimeZone(timeZone,DEFAULT_TIMEZONE);
 const cacheKey=`${Number(latitude).toFixed(3)},${Number(longitude).toFixed(3)},${tz}`;
 let data=weatherForecastCache.get(cacheKey)?.data;
 if(!data){
  const upstream=await fetch(buildOpenMeteoForecastUrl({latitude,longitude,timezone:tz}),{signal:AbortSignal.timeout(6000)});
  if(!upstream.ok)return null;
  const raw=await upstream.json();
  data={daily:raw.daily||{},hourly:raw.hourly||{}};
  weatherForecastCache.set(cacheKey,{expires:Date.now()+30*60_000,data});
 }
 const idx=(data.daily?.time||[]).indexOf(date);
 if(idx===-1)return null;
 const info=getWeatherInfo(data.daily.weather_code?.[idx]);
 return {
  emoji:info.emoji,
  rainProbability:data.daily.precipitation_probability_max?.[idx]??0,
  tempMin:data.daily.temperature_2m_min?.[idx],
  tempMax:data.daily.temperature_2m_max?.[idx]
 };
}
const server=http.createServer(handleRequest);
export { server, db, handleRequest, syncEngine, calendarMoves, startReminderWorker };
const shouldListen = !process.env.NODE_TEST_CONTEXT && (process.argv[1]?.endsWith('server.mjs') || process.env.pm_id !== undefined || process.env.PM2_HOME);
if (shouldListen) {
  server.listen(port,'127.0.0.1',()=>console.log(`모아 캘린더: ${origin} (포트 ${port})${demo?' (개발용 체험 모드)':''}`));
  calendarMoves.start();
  syncEngine.startBackgroundSync(Number(process.env.CALDAV_SYNC_INTERVAL_MS || 15 * 60 * 1000));
  startSessionCleanup({run});
  startReminderWorker({all,run,fetchWeather:fetchTodayWeatherSummary});
}
