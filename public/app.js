import { createWiki } from './wiki.js?v=20261208-share-links-v1';
import { locale, translateMessage, languageControl, getTheme, setTheme } from './locale.js?v=20270102-delete-key-v1';
import { english, assigneeCopy } from './translations.js?v=20270102-delete-key-v1';
import { bindLaneDrag, lanePeriod, renderAssigneeLanes } from './assignee-lanes.js?v=20261207-assignee-lanes';
import { EVENT_COLORS, shiftLocalDateTime, weeklyEventRanges, repeatEventRanges, isValidLocalDateTime, calculateDdayDiff, formatDdayLabel, sortDdayEvents, moveDdayOrder, resolveAdjustedEndDateTime, compareEventsBySortOrder, reorderEventIds, moveEventIdByStep, searchEvents } from './event-utils.js?v=20270102-delete-key-v1';
import { DEFAULT_TIMEZONE, getSupportedTimeZones, isValidTimeZone, getBrowserTimeZone, resolveTimeZone, todayInTimeZone, zonedLocalToUtc, utcToZonedLocal, formatOffsetLabel, formatTimeZoneOptionLabel, projectEventToTimeZone } from './timezone.js?v=20261208-tz-v1';
import { getHoliday, getActiveRegion, getRegionName } from './holidays.js?v=20261028-instant-calendar-v1';
import { formatKoreanLunarDate, getKoreanLunarDate } from './lunar.js?v=20261028-instant-calendar-v1';
import { WEATHER_PRESET_LOCATIONS, parseOpenMeteoDaily, renderWeatherBadgeHtml, renderHourlyWeatherItemsHtml, getSavedWeatherLocation, saveWeatherLocation, isWeatherEnabled, setWeatherEnabled, getWeatherLocationDisplayName, buildOpenMeteoForecastUrl, buildOpenMeteoGeocodingUrl } from './weather.js?v=20261028-cancel-v1';
import { createSandboxCalendar, createSandboxStore } from './sandbox.js?v=20270102-delete-key-v1';
import { parseQuickAddInput, buildMapUrls } from './quick-add.js?v=20261208-tz-v1';
import { createLoginDevices, remoteLogoutMessage } from './login-devices.js?v=20270102-delete-key-v1';
import { createAiConnections } from './ai-connections.js?v=20270102-delete-key-v1';
import { createMoneyField, moneyCopyFor, moneyState, monthlyMoney, renderMonthlyMoney, settleLabel, signedWon } from './event-money.js?v=20270102-delete-key-v1';
import { startUsageClicks } from './usage-clicks.js?v=20270102-delete-key-v1';
import { initMonthScroll } from './month-scroll.js?v=20270102-delete-key-v1';
import { createBoardAndInboxController } from './board-and-inbox.js?v=20261208-share-links-v1';
const $ = s=>document.querySelector(s);
const app=$('#app');
const mobileCalendar=window.matchMedia('(max-width:600px)');
mobileCalendar.addEventListener('change',()=>{
 if(current)renderCalendar();
});
// Desktop layout where the calendar column has a fixed height (see style.css, min-width:851px).
const fillCalendar=window.matchMedia('(min-width:851px)');
let lastMonthLayoutKey='',monthResizeTimer=0,monthSections=[];
let deletingCalendarId=null;
let me={providers:{kakao:true,google:true}}, calendars=[], current, events=[], connection, sessions=[], connected=false, editing=null;
let sandboxMode=false, sandboxStore=null;
const boardInbox=typeof createBoardAndInboxController==='function'?createBoardAndInboxController({
 api:(p,m,b)=>api(p,m,b),
 toast:(msg,opts)=>toast(msg,opts),
 onWikiOpen:()=>{renderWiki();loadWikiPosts().catch(e=>toast(e.message));},
 getLocale:()=>locale,
 tr:msg=>tr(msg),
 getCurrentCalendar:()=>current,
 isCalendarReadOnly:cal=>calendarIsReadOnly(cal),
 isSandboxMode:()=>sandboxMode,
 getMe:()=>me,
 exitSandboxToLogin:()=>exitSandboxToLogin(),
 openTaskLink:(calendarId,taskId)=>openTaskLink(calendarId,taskId)
}):{getWorkspaceMode:()=>'calendar',setWorkspaceMode:()=>{},syncWorkspaceModeUI:()=>{},loadTaskBoard:async()=>{},initTaskCardDialogListeners:()=>{},openInboxDialog:()=>{},refreshUnreadCount:()=>{},handleIncomingInboxEvent:()=>{},handleTasksStreamEvent:()=>{},getUnreadCount:()=>0};
function trackFunnel(eventName,meta){
 try{window.MoaAnalytics?.track(eventName,meta);}catch{}
}
startUsageClicks({
 isActive:()=>Boolean(me?.user)&&!sandboxMode&&!me.user.id?.startsWith('demo:'),
 isMobile:()=>!fillCalendar.matches,
 storage:{getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value)},
 // keepalive lets the report finish while the page is being left. A lost report is fine, so errors are ignored.
 send:report=>{fetch('/api/usage/clicks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report),keepalive:true}).catch(()=>{});},
});
function isKakaoInApp(){
 try{return /KAKAOTALK/i.test(navigator.userAgent||'');}catch{return false;}
}
function hasNativeShare(){
 return typeof navigator!=='undefined'&&typeof navigator.share==='function';
}
async function shareLink({title,text,url,fallbackInput,copiedToast='링크를 복사했어요.'}){
 if(!url)return;
 if(hasNativeShare()){
  try{
   await navigator.share({title:title||'모아 캘린더',text:text||'',url});
   toast(tr('링크를 공유했어요.'));
   return;
  }catch(err){
   if(err?.name==='AbortError')return;
  }
 }
 try{
  await navigator.clipboard.writeText(url);
  toast(tr(copiedToast));
 }catch{
  fallbackInput?.select?.();
  toast(tr('링크를 선택했어요. 직접 복사해 주세요.'));
 }
}
function syncNativeShareButtons(){
 const supported=hasNativeShare();
 document.querySelectorAll('.native-share-btn').forEach(btn=>{btn.hidden=!supported;});
}
let monthlyItems=[], monthlyLoadError=false, monthlyLoading=true, eventLoadRequest=0;
let editingMonthlyItem=null, monthlySaving=false;
const monthlyChecking=new Set();
let monthlyCollapsed=true;

let month=new Date(new Date().getFullYear(),new Date().getMonth(),1), selected=dateKey(new Date());
let viewMode='month'; // 'day' | 'week' | 'month'
let showFreeSlots=false;
let showAssigneeLanes=false, laneScrollKey='', laneScroll=0, assigneeFormRequest=0;
const assigneeRosters=new Map();
let quickAddOpen=false;
let selectedCalendarIds=new Set();
let userCalendarColors={};
let activeColorPickerCalId=null;
const calendarStreams=new Map();
const calendarColorNames={sage:'초록색',blue:'파란색',peach:'살구색',lavender:'보라색',coral:'빨간색',rose:'분홍색',yellow:'노란색',teal:'민트색',orange:'주황색',cyan:'하늘색',indigo:'남색',slate:'회색'};
const dateNotes=new Map(), monthNotes=new Map();
let wiki, wikiPostsState;
let notesRequest=0, monthNotesRequest=0;
let weatherForecast={};
let weatherLocation=getSavedWeatherLocation();
let weatherRequest=0;
let selectedEvent=null; // selected event object for copy-paste or selection highlight
let copiedEvent=null;   // copied event object for Cmd+C / Cmd+V
let dragEvent=null;     // event being dragged
let resizingEvent=null; // event being resized in day view

// Restore cached preferences only after their state variables are initialized.
try{const cachedMe=JSON.parse(localStorage.getItem('moa_cached_me'));if(cachedMe?.user)me=cachedMe;}catch{}
try{const cachedCals=JSON.parse(localStorage.getItem('moa_cached_calendars'));if(Array.isArray(cachedCals)&&cachedCals.length)calendars=cachedCals;}catch{}
loadUserCalendarPreferences();
if(calendars.length){
 const pathSlug=location.pathname.replace(/^\/+/,'').split('/')[0];
 if(pathSlug&&!['invite','en','ko','ja'].includes(pathSlug)){const match=calendars.find(c=>c.slug===pathSlug||c.id===pathSlug);if(match)current=match;}
 if(!current)current=calendars.find(c=>c.id===sessionStorage.getItem('calendar'))||calendars[0];
 initSelectedCalendars();
}

function loadUserCalendarPreferences(){
 try{userCalendarColors=JSON.parse(localStorage.getItem('moa_calendar_colors'))||{};}catch{userCalendarColors={};}
}
function getCalendarColor(cal){
 if(!cal)return 'sage';
 return userCalendarColors[cal.id]||cal.color||'sage';
}
function initSelectedCalendars(){
 let saved;
 try{saved=JSON.parse(localStorage.getItem('moa_selected_calendars'));}catch{}
 if(Array.isArray(saved)){
  const valid=saved.filter(id=>calendars.some(c=>c.id===id));
  selectedCalendarIds=new Set(valid);
  return;
 }
 selectedCalendarIds=new Set(calendars.map(c=>c.id));
}
function saveSelectedCalendars(){
 try{localStorage.setItem('moa_selected_calendars',JSON.stringify([...selectedCalendarIds]));}catch{}
}

function dateKey(d){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function getActiveWorkspaceTimeZone(){
 return current?.workspace_timezone||calendars[0]?.workspace_timezone||DEFAULT_TIMEZONE;
}
function getEffectiveTimeZone(){
 return resolveTimeZone({
  userTimeZone:me?.user?.timezone,
  browserTimeZone:getBrowserTimeZone(),
  workspaceTimeZone:getActiveWorkspaceTimeZone()
 });
}
function todayKey(){return todayInTimeZone(getEffectiveTimeZone());}
function dateFromKey(k){const [y,m,d]=String(k).split('-').map(Number);return new Date(y,m-1,d);}
function withUtcEventPayload(payload,tz=getEffectiveTimeZone()){
 if(!payload)return payload;
 if(payload.all_day){
  const startDate=payload.start_date||String(payload.start||'').slice(0,10);
  const endDate=payload.end_date||String(payload.end||'').slice(0,10);
  return {...payload,start:`${startDate}T00:00`,end:`${endDate}T00:00`,start_date:startDate,end_date:endDate,timezone:tz};
 }
 const startAt=zonedLocalToUtc(String(payload.start).slice(0,16),tz).toISOString();
 const endAt=zonedLocalToUtc(String(payload.end).slice(0,16),tz).toISOString();
 return {...payload,start:startAt,end:endAt,start_at:startAt,end_at:endAt,timezone:tz};
}
function buildTimeZoneOptionsHtml(selectedTz='',{includeAuto=false}={}){
 const zones=getSupportedTimeZones();
 const now=new Date();
 const groups=new Map();
 for(const tz of zones){
  const slash=tz.indexOf('/');
  const region=slash===-1?'UTC':tz.slice(0,slash);
  if(!groups.has(region))groups.set(region,[]);
  groups.get(region).push(tz);
 }
 let html='';
 if(includeAuto){
  const browserTz=getBrowserTimeZone();
  const autoLabel=browserTz
   ?`${tr('자동')} (${tr('브라우저 시간대')}: ${formatTimeZoneOptionLabel(browserTz,now)})`
   :`${tr('자동')} (${tr('워크스페이스 시간대')}: ${formatTimeZoneOptionLabel(getActiveWorkspaceTimeZone(),now)})`;
  html+=`<option value="" ${!selectedTz?'selected':''}>${esc(autoLabel)}</option>`;
 }
 for(const [region,list] of groups){
  html+=`<optgroup label="${esc(region)}">${list.map(tz=>`<option value="${esc(tz)}" ${tz===selectedTz?'selected':''}>${esc(formatTimeZoneOptionLabel(tz,now))}</option>`).join('')}</optgroup>`;
 }
 return html;
}
function renderCalendarTzBadge(){
 const badge=$('#calendar-tz-badge');
 if(!badge)return;
 const effectiveTz=getEffectiveTimeZone();
 const browserTz=getBrowserTimeZone();
 const differs=Boolean(browserTz&&effectiveTz!==browserTz);
 badge.hidden=!differs;
 if(differs){
  const label=formatTimeZoneOptionLabel(effectiveTz);
  badge.textContent=`🌐 ${label}`;
  badge.title=`${tr('표시 시간대')}: ${label} (${tr('브라우저 시간대')}: ${browserTz})`;
 }
 const footer=$('.calendar-footer span');
 if(footer)footer.textContent=getCalendarFooterText();
}
function reprojectLoadedEvents(){
 const tz=getEffectiveTimeZone();
 events=events.map(ev=>projectEventToTimeZone(ev,tz));
 renderCalendarTzBadge();
 scheduleBrowserReminders();
}
function updateUserTimezoneSettingsUI(){
 const select=$('#user-timezone-select');
 const hint=$('#user-timezone-hint');
 if(!select)return;
 const savedTz=me?.user?.timezone||'';
 select.innerHTML=buildTimeZoneOptionsHtml(savedTz,{includeAuto:true});
 select.value=savedTz;
 select.disabled=!me?.user||sandboxMode;
 if(hint){
  const effectiveTz=getEffectiveTimeZone();
  const browserTz=getBrowserTimeZone();
  if(savedTz&&browserTz&&savedTz!==browserTz){
   hint.textContent=`${tr('현재 표시 시간대')}: ${formatTimeZoneOptionLabel(effectiveTz)} · ${tr('브라우저 시간대')}: ${browserTz}`;
  }else if(savedTz){
   hint.textContent=`${tr('현재 표시 시간대')}: ${formatTimeZoneOptionLabel(effectiveTz)}`;
  }else{
   hint.textContent=`${tr('자동 설정 시 브라우저 시간대, 없으면 워크스페이스 시간대를 사용해요.')} (${formatTimeZoneOptionLabel(effectiveTz)})`;
  }
 }
}
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const tr=s=>translateMessage(s);
const laneCopy=assigneeCopy[locale]||assigneeCopy.en;

async function api(path,method='GET',data){
 if(sandboxMode&&sandboxStore){
  const local=sandboxStore.handleApi(path,method,data);
  if(local!==null)return local;
  throw Object.assign(new Error(tr('공유 기능과 설정은 로그인 후 바로 사용할 수 있어요!')),{status:403});
 }
 const r=await fetch(path,{method,headers:method==='GET'?{}:{'Content-Type':'application/json'},...(data?{body:JSON.stringify(data)}:{})});
 const raw=await r.text();
 let b={};
 if(raw){try{b=JSON.parse(raw);}catch{if(r.ok)throw new Error(tr('요청에 실패했습니다.'));}}
 if(!r.ok){if(r.status===401&&!path.startsWith('/auth/email/')){connection?.close();location.reload();}const fallback=r.status>=500?'요청 처리 중 오류가 발생했습니다.':'요청에 실패했습니다.';throw Object.assign(new Error(b.error===assigneeCopy.ko.invalid?laneCopy.invalid:translateMessage(b.error||fallback)),{status:r.status});}
 return b;
}

function enterSandboxMode(source='login'){
 sandboxMode=true;
 sandboxStore=createSandboxStore(typeof localStorage!=='undefined'?localStorage:null,new Date(),locale);
 const demoCal=createSandboxCalendar(locale);
 calendars=[demoCal];
 current=demoCal;
 selectedCalendarIds=new Set([demoCal.id]);
 me={...me,user:null,sandbox:true};
 trackFunnel('sandbox_start',{source});
 renderShell();
 renderCalendar();
 loadWeatherForecast();
 selectCalendar(demoCal.id,false);
 restoreCalendarView();
 boardInbox.refreshUnreadCount();
}

function exitSandboxToLogin(){
 sandboxMode=false;
 sandboxStore=null;
 calendars=[];
 current=null;
 events=[];
 monthlyItems=[];
 if(location.search.includes('try=')){
  const u=new URL(location.href);
  u.searchParams.delete('try');
  history.replaceState({},'',u.pathname+(u.search?u.search:''));
 }
 renderLogin();
}

async function migrateSandboxEventsIfAny(){
 try{
  const store=createSandboxStore(localStorage,new Date(),locale);
  const userEvents=store.getUserCreatedEvents();
  if(!userEvents.length)return 0;
  const target=defaultCalendar();
  if(!target)return 0;
  let migrated=0;
  for(const ev of userEvents){
   try{
    await api(`/api/calendars/${target.id}/events`,'POST',{
     title:ev.title,
     start:ev.start,
     end:ev.end,
     all_day:Boolean(ev.all_day),
     color:ev.color||'sage',
     category:ev.category||'',
     notes:ev.notes||'',
     is_todo:Boolean(ev.is_todo),
     completed:Boolean(ev.completed),
     is_dday:Boolean(ev.is_dday),
     is_cancelled:Boolean(ev.is_cancelled),
     reminder_enabled:Boolean(ev.reminder_enabled),
     reminder_minutes:Number(ev.reminder_minutes||10),
     money:ev.money||null
    });
    migrated++;
   }catch{}
  }
  store.clear();
  return migrated;
 }catch{return 0;}
}

async function importPendingSharedScheduleIfAny(){
 let pendingToken='';
 try{pendingToken=sessionStorage.getItem('moa_pending_import_share')||'';}catch{}
 if(!pendingToken)return null;
 try{sessionStorage.removeItem('moa_pending_import_share');}catch{}
 try{
  const result=await api(`/api/schedule-shares/${encodeURIComponent(pendingToken)}/import`,'POST',{});
  trackFunnel('share_import_completed',{source:'share_page'});
  return result;
 }catch(e){
  toast(e.message);
  return null;
 }
}

const ONBOARDING_TEMPLATES=[
 {id:'couple',emoji:'💛',label:'커플 캘린더',name:'우리 둘의 캘린더',color:'rose'},
 {id:'family',emoji:'🏡',label:'가족 캘린더',name:'우리 가족 캘린더',color:'sage'},
 {id:'study',emoji:'📚',label:'스터디 · 모임',name:'스터디 · 모임 캘린더',color:'blue'}
];
function renderOnboardingTemplatesHtml(){
 if(calendars.length>1)return '';
 return `<div class="onboarding-templates" id="onboarding-templates" role="group" aria-label="${tr('함께 쓸 캘린더를 바로 만들 수도 있어요')}"><span class="onboarding-templates-head">${tr('함께 쓸 캘린더를 바로 만들 수도 있어요')}</span><div class="onboarding-template-chips">${ONBOARDING_TEMPLATES.map(tpl=>`<button type="button" class="onboarding-template-chip" data-onboarding-template="${tpl.id}"><span aria-hidden="true">${tpl.emoji}</span>${tr(tpl.label)}</button>`).join('')}</div></div>`;
}
function attachOnboardingTemplateHandlers(box,onCreated){
 if(!box)return;
 box.querySelectorAll('[data-onboarding-template]').forEach(btn=>{
  btn.addEventListener('click',async()=>{
   const tpl=ONBOARDING_TEMPLATES.find(t=>t.id===btn.dataset.onboardingTemplate);
   if(!tpl)return;
   btn.disabled=true;
   try{
    const created=await api('/api/calendars','POST',{name:tr(tpl.name)});
    await api(`/api/calendars/${created.id}/settings`,'PUT',{name:tr(tpl.name),color:tpl.color}).catch(()=>{});
    onCreated();
    trackFunnel('template_calendar_created',{source:tpl.id});
    calendars=await api('/api/calendars');
    await selectCalendar(created.slug||created.id);
    openShareDialog();
   }catch(err){
    toast(err.message);
    btn.disabled=false;
   }
  });
 });
}

let toastTimer;
// toast(message) or toast(message,{action:{label,onClick}}) — an action (e.g. 실행 취소) keeps the toast up a little longer
function toast(t,opts={}){
 const el=$('#toast');
 el.replaceChildren(document.createTextNode(t));
 const action=opts?.action;
 if(action){
  const b=document.createElement('button');
  b.type='button';b.className='toast-action';b.textContent=action.label;
  b.onclick=()=>{el.classList.remove('show');clearTimeout(toastTimer);action.onClick();};
  el.append(b);
 }
 el.classList.toggle('has-action',Boolean(action));
 el.classList.add('show');
 clearTimeout(toastTimer);
 toastTimer=setTimeout(()=>el.classList.remove('show'),action?6500:3500);
}
const undoLabel=()=>tr('실행 취소');
const emptyIcon='<span class="empty-icon">▦</span>';

function renderLoading(title='불러오는 중...',sub='잠시만 기다려 주세요.'){
 app.innerHTML=`<main class="loading"><div class="loading-box"><div class="loading-spinner"></div><h1 class="loading-title">${esc(title)}</h1><p class="loading-sub">${esc(sub)}</p></div></main>`;
}

async function boot(){
 try{
  loadUserCalendarPreferences();
  const isAuthRoute=location.pathname.startsWith('/auth')||location.search.includes('error=');
  if(!$('#workspace-root')&&!isAuthRoute&&!location.pathname.startsWith('/invite/')){
   renderShell();
   renderCalendar();
  }
  me=await api('/api/me');
  // Session state is known: from here on we render either the login page or the real workspace.
  document.documentElement.removeAttribute('data-boot');
  const urlParams=new URLSearchParams(location.search);
  const refSource=urlParams.get('ref');
  if(refSource==='share'){
   try{
    if(!sessionStorage.getItem('moa_share_cta_tracked')){
     sessionStorage.setItem('moa_share_cta_tracked','1');
     trackFunnel('share_cta_clicked',{source:'share'});
    }
   }catch{trackFunnel('share_cta_clicked',{source:'share'});}
  }
  const importShareToken=urlParams.get('import_share');
  if(importShareToken&&/^[a-zA-Z0-9_-]+$/.test(importShareToken)){
   try{sessionStorage.setItem('moa_pending_import_share',importShareToken);}catch{}
   urlParams.delete('import_share');
   const clean=location.pathname+(urlParams.toString()?`?${urlParams.toString()}`:'');
   history.replaceState({},'',clean);
  }
  if(urlParams.get('welcome')==='1'){
   trackFunnel('signup_complete',{source:'oauth'});
   urlParams.delete('welcome');
   const clean=location.pathname+(urlParams.toString()?`?${urlParams.toString()}`:'');
   history.replaceState({},'',clean);
  }
  const loginErr=urlParams.get('error');
  let loginErrMsg='';
  if(loginErr){
   if(loginErr==='state_mismatch'||loginErr==='oauth_expired'||loginErr==='oauth_consumed'){
    loginErrMsg='로그인 세션이 만료되었습니다. 다시 시도해 주세요.';
   } else if(loginErr==='calendar_permission_denied'){
    loginErrMsg='구글 캘린더 읽기 권한에 동의해야 일정을 가져올 수 있어요.';
   } else if(loginErr==='link_session_changed'){
    loginErrMsg='계정 연결 세션이 변경되었어요. 다시 연결해 주세요.';
   } else if(loginErr==='google_account_mismatch'){
    loginErrMsg='로그인에 연결된 Google 계정을 선택해 주세요.';
   } else if(loginErr==='login'){
    loginErrMsg='로그인이 취소되었거나 실패했습니다.';
   }
   history.replaceState({},'',location.pathname);
  }
  if(!me.user){
   try{localStorage.removeItem('moa_cached_me');localStorage.removeItem('moa_cached_calendars');}catch{}
   closeSettingsPage();
   if(urlParams.get('try')==='1'&&!location.pathname.startsWith('/invite/')){
    return enterSandboxMode(refSource||'url');
   }
   return renderLogin(loginErrMsg);
  }
  sandboxMode=false;
  sandboxStore=null;
  try{localStorage.setItem('moa_cached_me',JSON.stringify(me));}catch{}
  if(location.pathname.startsWith('/invite/workspace/')){
   try{
    const result=await api(`/api/workspace-invites/${location.pathname.split('/')[3]}`,'POST',{});
    selectedWorkspaceId=result.id;
    history.replaceState({},'','/settings/workspaces');
    toast('워크스페이스에 참여했어요.');
   }catch(e){renderLogin(e.message,true);return;}
  }else if(location.pathname.startsWith('/invite/')){
   try{
    const result=await api(`/api/invite/${location.pathname.split('/')[2]}`,'POST',{});
    sessionStorage.setItem('calendar',result.id);
    history.replaceState({},'','/');
    trackFunnel('invite_accepted',{source:'invite_link'});
    toast('캘린더에 참여했어요.');
   }catch(e){renderLogin(e.message,true);return;}
  }
  linkPushToLogin();
  calendars=await api('/api/calendars');
  const migratedCount=await migrateSandboxEventsIfAny();
  const importedShare=await importPendingSharedScheduleIfAny();
  if(importedShare?.calendarId){
   calendars=await api('/api/calendars');
   sessionStorage.setItem('calendar',importedShare.calendarId);
  }
  try{localStorage.setItem('moa_cached_calendars',JSON.stringify(calendars));}catch{}
  loadUserCalendarPreferences();
  if(urlParams.get('linked')){
   const pName=urlParams.get('linked')==='google'?'Google':'카카오';
   toast(`${pName} 계정이 연동되었어요.`);
   history.replaceState({},'',location.pathname);
  } else if(urlParams.get('error')==='already_linked'){
   toast('이미 다른 사용자에 연동되어 있는 계정입니다.');
   history.replaceState({},'',location.pathname);
  }
  const pathSlug=location.pathname.replace(/^\/+/,'').split('/')[0];
  current=calendars.find(c=>c.slug===pathSlug||c.id===pathSlug) || calendars.find(c=>c.id===sessionStorage.getItem('calendar')) || calendars[0];
  selected=todayKey();
  const initToday=dateFromKey(selected);
  month=new Date(initToday.getFullYear(),initToday.getMonth(),1);
  initSelectedCalendars();
  renderShell();
  renderCalendar();
  loadWeatherForecast();
  boardInbox.refreshUnreadCount();
  if(current){
   selectCalendar(current.slug||current.id,false);
   if(pathSlug===current.slug || pathSlug===current.id)restoreCalendarView();
   else if(urlParams.get('view')==='wiki')toast(tr('접근할 수 없는 캘린더예요.'));
   else if(location.pathname==='/' && !location.search)updateCalendarAddress('calendar','',true);
   if(!urlParams.get('view')&&me.user.viewMode==='todo'&&boardInbox.getWorkspaceMode()==='calendar'){
    boardInbox.setWorkspaceMode('todo');updateCalendarAddress('todo','',true);
   }
  }
  if(me.user.viewMode===null)openHomeViewChooser();
  handleWidgetUrlParams();handleTaskLinkParams();
  if(isSettingsRoute())restoreSettingsRoute();
  if(migratedCount>0)toast(tr('체험 중 만든 일정을 내 캘린더로 옮겼어요!'));
  else if(importedShare){
   toast(importedShare.importedCount>0?tr('공유 일정을 내 캘린더에 복사했어요!'):tr('이미 모두 등록된 일정이에요.'));
  }
  else if(loginErrMsg)toast(translateMessage(loginErrMsg));
 }catch(e){
  const guestBoot=document.documentElement.hasAttribute('data-boot');
  document.documentElement.removeAttribute('data-boot');
  if(!$('#workspace-root')||guestBoot){
   app.innerHTML=`<main class="fatal"><h1>연결을 확인해 주세요</h1><p>${esc(e.message)}</p><button id="retry" class="primary">다시 시도</button></main>`;
   $('#retry').onclick=boot;
  }else{
   toast(e.message);
  }
 }
}

function renderLogin(error='',signedIn=false){
 const currentUrl=encodeURIComponent(location.pathname+location.search);
 const kakaoBtn=me.providers.kakao?`<a class="social kakao" href="/auth/kakao?next=${currentUrl}"><b>●</b> 카카오로 시작하기</a>`:`<a class="social kakao unavailable" aria-disabled="true"><b>●</b> 카카오로 시작하기</a>`;
 const googleBtn=me.providers.google?`<a class="social google" href="/auth/google?next=${currentUrl}"><b>G</b> Google로 시작하기</a>`:`<a class="social google unavailable" aria-disabled="true"><b>G</b> Google로 시작하기</a>`;
 const kakaoNotice=isKakaoInApp()?`<div class="inapp-browser-notice" role="note"><strong>${tr('카카오톡 내부 브라우저 안내')}</strong>${tr('카카오톡 내부 브라우저에서는 Google 로그인이 제한될 수 있어요. 카카오로 시작하기를 이용하거나 외부 브라우저로 열어주세요.')}<div><a href="kakaotalk://web/openExternal?url=${encodeURIComponent(location.href)}">${tr('외부 브라우저로 열기 ↗')}</a></div></div>`:'';
 const sandboxCta=!signedIn&&!location.pathname.startsWith('/invite/')?`<div class="sandbox-try-wrap"><button type="button" id="start-sandbox-btn" class="sandbox-try-btn">${tr('✨ 로그인 없이 먼저 둘러보기')}</button></div>`:'';
 app.innerHTML=`<main class="login"><section class="login-story"><a class="brand" href="/"><span class="brand-mark">m</span>모아<span class="brand-sub">moa calendar</span></a><div class="story-copy"><span class="eyebrow">A LITTLE MORE TOGETHER</span><h1>각자의 하루를,<br>우리의 시간으로.</h1><p>함께할 시간을 모으는 가장 쉬운 방법.<br>링크 하나로 초대하고, 같은 캘린더에서 만나요.</p><div class="story-tags"><span>↗ ${tr('링크로 간편 초대')}</span><span>◉ ${tr('실시간 일정 공유')}</span><span>🌤 ${tr('날씨 확인')}</span><span>🚩 ${tr('D-Day 디데이')}</span><span class="story-tag-new">✉ ${tr('쪽지함')}<em>NEW</em></span><span class="story-tag-new">🗂 Task Board<em>NEW</em></span></div></div><div class="illustration" aria-hidden="true"><div class="paper"><div class="paper-top">OUR DAYS <span>함께하는 10월 ⛅ 19°</span></div><div class="paper-grid">${Array.from({length:21},(_,i)=>`<span>${i+1}</span>`).join('')}</div><div class="paper-event coral paper-dday">제주 여행 <span>D-5</span></div><div class="paper-event sage">함께하는 저녁 <span>19:00</span></div><div class="paper-event peach">주말 나들이 <span>10:00</span></div></div><div class="float-note">● 함께 보고 있어요</div><div class="float-postit"><span class="float-postit-label">진행 중</span><strong>장보기 체크리스트</strong><small>바비큐 재료 확인</small></div><div class="float-dm"><span class="float-dm-avatar">지</span><span><strong>지영</strong>저녁 7시 괜찮아? 🙌</span><em>읽음</em></div></div><p class="story-footer">작은 약속부터, 함께 만드는 일상까지.</p></section><section class="login-panel"><div class="login-box"><span class="eyebrow">WELCOME TO MOA</span><h2>${signedIn?'초대를 확인해 주세요':location.pathname.startsWith('/invite/')?'함께할 시간에 초대받았어요':'반가워요, 모아입니다'}</h2><p class="muted">${signedIn?'초대한 사람에게 새로운 링크를 요청해 주세요.':'이메일 또는 소셜 계정으로 로그인하고, 함께할 캘린더를 시작하세요.'}</p>${error?`<p class="form-error">${esc(error)}</p>`:''}${signedIn?'<a class="primary full" href="/">내 캘린더로 이동</a>':`${kakaoNotice}<div class="social-login-group">${isKakaoInApp()?kakaoBtn+googleBtn:googleBtn+kakaoBtn}</div>${sandboxCta}<div class="auth-divider"><span>${tr('또는 이메일로')}</span></div><div class="email-auth"><div class="auth-mode-tabs" role="tablist"><button type="button" class="auth-mode active" data-auth-mode="login" role="tab" aria-selected="true">${tr('로그인')}</button><button type="button" class="auth-mode" data-auth-mode="register" role="tab" aria-selected="false">${tr('회원가입')}</button></div><form id="email-auth-form"><label id="auth-name-wrap" hidden>${tr('이름')}<input id="auth-name" name="name" maxlength="100" autocomplete="name" placeholder="${tr('이름')}"></label><label>${tr('이메일 주소')}<input id="auth-email" name="email" type="email" maxlength="254" autocomplete="email" required placeholder="name@example.com"></label><label>${tr('비밀번호')}<input id="auth-password" name="password" type="password" minlength="1" maxlength="128" autocomplete="current-password" required placeholder="${tr('비밀번호')}" aria-describedby="auth-password-help"></label><label id="auth-confirm-wrap" hidden>${tr("비밀번호 확인")}<input id="auth-confirm" type="password" minlength="12" maxlength="128" autocomplete="new-password" placeholder="${tr("비밀번호 확인")}"></label><label id="auth-terms-wrap" class="auth-terms" hidden><input id="auth-terms" type="checkbox"><span>${tr("서비스 이용약관에 동의합니다.")} <a href="/terms.html" target="_blank" rel="noopener">${tr("서비스 이용약관")}</a> · <a href="/privacy.html" target="_blank" rel="noopener">${tr("개인정보 처리방침")}</a></span></label><small id="auth-password-help" class="auth-help">${tr('비밀번호를 입력해 주세요.')}</small><p id="auth-error" class="form-error" role="alert"></p><button id="email-auth-submit" class="primary full" type="submit">${tr('로그인')}</button></form></div>${me.demo?'<div class="demo-section"><span>개발용 체험</span><form id="demo-form"><label class="sr-only" for="demo-name">체험 이름</label><input id="demo-name" maxlength="30" placeholder="체험할 이름" required><button class="secondary" type="submit">둘러보기 →</button></form><small>개발 환경에서만 제공되는 테스트 로그인입니다.</small></div>':''}`}</div><div class="login-bottom"><div class="login-legal-links"><a href="/privacy.html?v=20261014-email-auth-v1" target="_blank">개인정보 처리방침</a><span>·</span><a href="/terms.html?v=20261014-todo-v2" target="_blank">서비스 이용약관</a></div><span>나의 일정도, 우리의 약속도. 모아.</span></div></section>${signedIn?'':`<section class="login-features" aria-labelledby="login-features-title"><div class="login-features-inner"><span class="eyebrow">WHAT YOU CAN DO</span><h2 id="login-features-title">일정부터 할 일, 대화까지 모아에서 함께</h2><p class="login-features-lead">공유 캘린더에 공유 To Do List, 1:1 쪽지, 포스트잇 Task Board까지. 함께 쓰는 사람들과 필요한 건 모두 한곳에 모았어요.</p><figure class="board-demo"><div class="board-demo-stage" role="img" aria-label="Task Board 예시: 포스트잇 카드를 픽해서 할 일에서 진행 중, 완료로 옮기는 모습"><div class="board-demo-lanes" aria-hidden="true"><div class="board-demo-lane"><div class="board-demo-lane-head"><i class="dot-todo"></i>할 일</div><div class="board-demo-slot"></div><div class="board-demo-note blue"><b>장보기 체크리스트</b><small>바비큐 재료 확인</small></div></div><div class="board-demo-lane"><div class="board-demo-lane-head"><i class="dot-progress"></i>진행 중</div><div class="board-demo-slot"></div><div class="board-demo-note peach"><b>사진 앨범 정리</b><small>지영 · 11.30</small></div></div><div class="board-demo-lane"><div class="board-demo-lane-head"><i class="dot-done"></i>완료</div><div class="board-demo-slot"></div><div class="board-demo-note lavender"><b>모임 장소 정하기</b><small>투표 완료</small></div></div></div><div class="board-demo-track" aria-hidden="true"><div class="board-demo-mover"><div class="board-demo-note yellow is-moving"><b>주말 여행 숙소 예약</b><small>민수 · 12.06</small><span class="board-demo-check">✓</span><span class="board-demo-hand">✋</span></div></div></div></div><figcaption>포스트잇을 픽해서 <strong>할 일 → 진행 중 → 완료</strong>로 옮기면, 함께 쓰는 모두에게 실시간으로 반영돼요.</figcaption></figure><ul class="login-feature-grid"><li class="login-feature is-new"><span class="login-feature-icon" aria-hidden="true">☑</span><h3>공유 To Do List <em>NEW</em></h3><p>언제까지 · 누가 · 무엇을 해야 하는지 목록으로 함께 정리하고, 날짜순 · 담당자순으로 정렬해요. 완료한 일은 월별로 모아 봐요.</p></li><li class="login-feature is-new"><span class="login-feature-icon" aria-hidden="true">✉</span><h3>쪽지함 <em>NEW</em></h3><p>캘린더를 함께 쓰는 사람에게 1:1 쪽지를 보내고, 상대가 읽었는지 바로 확인하세요.</p></li><li class="login-feature is-new"><span class="login-feature-icon" aria-hidden="true">🗂</span><h3>Task Board <em>NEW</em></h3><p>할 일 · 진행 중 · 완료 보드에서 포스트잇 카드를 픽해서 옮기며 함께 진행 상황을 관리해요.</p></li><li class="login-feature"><span class="login-feature-icon" aria-hidden="true">📅</span><h3>실시간 공유 캘린더</h3><p>가족, 친구, 팀이 같은 캘린더에서 월간 · 주간 · 일간 일정을 실시간으로 함께 봐요.</p></li><li class="login-feature"><span class="login-feature-icon" aria-hidden="true">↗</span><h3>링크 하나로 초대</h3><p>초대 링크만 보내면 누구나 바로 같은 캘린더에 참여할 수 있어요.</p></li><li class="login-feature"><span class="login-feature-icon" aria-hidden="true">🗳</span><h3>약속 시간 투표</h3><p>후보 시간을 올리고 투표로 모두가 가능한 시간을 정해요.</p></li><li class="login-feature"><span class="login-feature-icon" aria-hidden="true">🌤</span><h3>날씨 · D-Day</h3><p>일정 날짜의 날씨와 중요한 날까지 남은 날을 한눈에 확인하세요.</p></li></ul><section class="login-faq" aria-labelledby="login-faq-title"><h2 id="login-faq-title">자주 묻는 질문</h2><details><summary>모아 캘린더는 무료인가요?</summary><p>네. 가입하면 공유 캘린더, To Do List, 쪽지함, Task Board를 모두 무료로 사용할 수 있어요.</p></details><details><summary>다른 사람과 캘린더나 To Do List를 어떻게 공유하나요?</summary><p>초대 링크를 만들어 보내면 받은 사람이 로그인 후 같은 캘린더와 To Do List에 바로 참여해요. 편집 권한과 보기 전용 권한 중에서 고를 수 있어요.</p></details><details><summary>달력 대신 To Do List로만 쓸 수 있나요?</summary><p>네. 가입할 때 달력 모드와 To Do List 모드 중 시작 화면을 고를 수 있고, 메뉴에서 언제든 바꿀 수 있어요.</p></details><details><summary>Google 캘린더나 iCloud 일정을 가져올 수 있나요?</summary><p>네. 설정에서 Google 캘린더를 가져오거나 iCloud 캘린더를 연동해 기존 일정을 한곳에 모을 수 있어요.</p></details></section></div></section>`}</main>`;
 const resetToken=new URLSearchParams(location.search).get('reset_token')||'';
 const authForm=$('#email-auth-form');
 if(authForm){
  let mode=resetToken?'reset':'login';
  const forgotWrap=document.createElement('div');
  forgotWrap.className='auth-forgot-wrap';
  forgotWrap.style.cssText='display:flex;justify-content:flex-end;margin:-4px 0 6px;';
  forgotWrap.innerHTML=`<button type="button" id="auth-forgot-toggle" class="text-button" style="font-size:12px;">${tr('비밀번호를 잊으셨나요?')}</button>`;
  authForm.insertBefore(forgotWrap,$('#auth-error'));
  const setMode=next=>{
   mode=next;
   const registering=mode==='register';
   const forgot=mode==='forgot';
   const resetting=mode==='reset';
   $('#auth-name-wrap').hidden=!registering;
   $('#auth-name').required=registering;
   $('#auth-terms-wrap').hidden=!registering;
   $('#auth-terms').required=registering;
   $('#auth-confirm-wrap').hidden=!(registering||resetting);
   $('#auth-confirm').required=registering||resetting;
   const emailLabel=$('#auth-email').closest('label');
   if(emailLabel)emailLabel.hidden=resetting;
   $('#auth-email').required=!resetting;
   const pwLabel=$('#auth-password').closest('label');
   if(pwLabel)pwLabel.hidden=forgot;
   $('#auth-password').required=!forgot;
   $('#auth-password').minLength=(registering||resetting)?12:1;
   $('#auth-password').autocomplete=(registering||resetting)?'new-password':'current-password';
   $('#auth-password-help').textContent=tr(
    forgot?'가입한 이메일을 입력하면 비밀번호 재설정 링크를 보내드려요.'
     :resetting?'새 비밀번호는 12자 이상이어야 합니다.'
     :registering?'비밀번호는 12자 이상이어야 합니다.'
     :'비밀번호를 입력해 주세요.'
   );
   $('#email-auth-submit').textContent=tr(
    forgot?'재설정 링크 받기':resetting?'새 비밀번호 저장':registering?'회원가입':'로그인'
   );
   forgotWrap.hidden=!(mode==='login'||mode==='forgot');
   const forgotToggle=$('#auth-forgot-toggle');
   if(forgotToggle)forgotToggle.textContent=tr(forgot?'로그인으로 돌아가기':'비밀번호를 잊으셨나요?');
   document.querySelectorAll('[data-auth-mode]').forEach(button=>{
    const active=button.dataset.authMode===mode;
    button.classList.toggle('active',active);
    button.setAttribute('aria-selected',String(active));
   });
   $('#auth-error').textContent='';
  };
  document.querySelectorAll('[data-auth-mode]').forEach(button=>button.onclick=()=>setMode(button.dataset.authMode));
  $('#auth-forgot-toggle').onclick=()=>setMode(mode==='forgot'?'login':'forgot');
  if(resetToken)setMode('reset');
  authForm.onsubmit=async event=>{
   event.preventDefault();
   const button=$('#email-auth-submit'),message=$('#auth-error');
   button.disabled=true;message.textContent='';
   try{
    if(mode==='forgot'){
     const res=await api('/auth/email/forgot','POST',{email:$('#auth-email').value.trim()});
     message.textContent='';
     toast(res?.message||tr('가입된 이메일이라면 비밀번호 재설정 안내를 보냈어요.'));
     setMode('login');
     return;
    }
    if(mode==='reset'){
     if($('#auth-password').value!==$('#auth-confirm').value)throw new Error(tr('비밀번호가 일치하지 않습니다.'));
     await api('/auth/email/reset','POST',{token:resetToken,password:$('#auth-password').value});
     toast(tr('비밀번호가 변경되었어요. 새 비밀번호로 로그인해 주세요.'));
     history.replaceState({},'',location.pathname);
     setMode('login');
     return;
    }
    const data={email:$('#auth-email').value,password:$('#auth-password').value};
    if(mode==='register'){
     if($('#auth-password').value!==$('#auth-confirm').value)throw new Error(tr('비밀번호가 일치하지 않습니다.'));
     data.name=$('#auth-name').value.trim();
     data.acceptedTerms=$('#auth-terms').checked;
    }
    const res=await api(`/auth/email/${mode}`,'POST',data);
    if(mode==='register'&&res?.isNewUser)trackFunnel('signup_complete',{source:'email'});
    await boot();
   }catch(error){message.textContent=error.message;}
   finally{button.disabled=false;}
  };
 }
 if($('#start-sandbox-btn'))$('#start-sandbox-btn').onclick=()=>enterSandboxMode('login_button');
 $('.login-box').insertAdjacentHTML('beforeend',languageControl());
 if($('#demo-form'))$('#demo-form').onsubmit=async e=>{e.preventDefault();try{await api('/auth/demo','POST',{name:$('#demo-name').value});await boot();}catch(e){toast(e.message);}};
}

let sidebarCollapsed = localStorage.getItem('moa_sidebar_collapsed') === 'true';
let rightCollapsed = localStorage.getItem('moa_right_collapsed') === 'true';
let updateSidebarState, updateRightState;

function formatKoreanTime(timeStr){
 if(!timeStr) return '';
 const [hStr, mStr] = timeStr.slice(11, 16).split(':');
 const h = parseInt(hStr, 10);
 const m = parseInt(mStr, 10);
 if(!Number.isFinite(h)||!Number.isFinite(m)) return '';
 if(locale==='en'){
  const period = h < 12 ? 'AM' : 'PM';
  const displayH = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${displayH}:${String(m).padStart(2,'0')} ${period}`;
 }
 const period = h < 12 ? '오전' : '오후';
 const displayH = h === 0 ? 12 : h > 12 ? h - 12 : h;
 if (m === 0) {
  return `${period}${displayH}시`;
 }
 return `${period}${displayH}시${m}분`;
}

function navIcon(kind,size=22){
 const paths={wiki:'<path d="M4 4h11a3 3 0 0 1 3 3v13H6a2 2 0 0 1-2-2V4Zm0 13a2 2 0 0 1 2-2h12M8 8h6"/>',calendar:'<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4M8.5 14h2M13.5 14h2M8.5 17h2"/>',board:'<rect x="3.5" y="4" width="17" height="16" rx="3"/><path d="M9.2 4v16M14.8 4v16M5.8 8h1.4M11.3 8h1.4M11.3 11h1.4M16.8 8h1.4"/>',inbox:'<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 7 8.5 6 8.5-6"/>',day:'<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 9h16M9 13h6M9 16h4"/>',week:'<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 9h16M9 9v11M15 9v11"/>',month:'<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 9h16M9 9v11M15 9v11M4 14h16"/>',sessions:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v1"/>',profile:'<circle cx="12" cy="8" r="4"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',todo:'<path d="m4 6.5 1.6 1.6L8.5 5M4 12.5l1.6 1.6 2.9-3.1M4 18.5l1.6 1.6 2.9-3.1M11.5 7h8.5M11.5 13h8.5M11.5 19h8.5"/>'};
 return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[kind]}</svg>`;
}
function renderMobileProfile(){
 if(!me?.user)return;
 const googleCalendarDisconnectLabel=locale==='en'?'Disconnect Google Calendar access':'Google 캘린더 권한 해제';
 const googleCalendarConnectLabel=locale==='en'?'Connect Google Calendar access':'Google 캘린더 권한 연결';
 $('#mobile-profile-name').textContent=me.user.name;
 $('#mobile-profile-avatar').textContent=me.user.name.slice(0,1);
 const provider=me.user.id.split(':')[0];
 $('#mobile-profile-login').textContent={kakao:'카카오 계정으로 로그인',google:'구글 계정으로 로그인',demo:'체험 계정'}[provider]||'로그인한 계정';
 $('#mobile-profile-calendar-count').textContent=calendars.length;
 $('#mobile-profile-calendars').innerHTML=calendars.length?calendars.map(c=>{
  const isGoogle=Boolean(c.is_google||c.name.includes('Google')||c.name.includes('구글'));
  const isICloud=Boolean(c.is_icloud||c.name.includes('iCloud')||c.name.includes('아이클라우드'));
  return `<button type="button" class="mobile-menu-item mobile-menu-calendar ${c.id===current?.id?'active':''}" data-profile-calendar="${esc(c.slug||c.id)}" aria-pressed="${c.id===current?.id}"><span class="dot calendar-color-dot ${esc(c.color||'sage')}" aria-hidden="true"></span><span>${esc(c.name)}</span>${isGoogle?'<small class="google-cal-pill" title="Google 캘린더 연동">G</small>':''}${isICloud?'<small class="icloud-cal-pill" title="iCloud 캘린더 연동">iCloud</small>':''}<small>${{owner:'관리자',editor:'편집',viewer:'보기'}[c.role]||''}</small></button>`;
 }).join(''):'<p class="muted small">아직 참여한 캘린더가 없어요.</p>';

 const linkedEl = $('#profile-linked-accounts');
 if(linkedEl){
  if(me.demo && me.user.id.startsWith('demo:')){
   $('#profile-linked-section').hidden = true;
  } else {
   $('#profile-linked-section').hidden = false;
   const linked = Array.isArray(me.user.linked) ? me.user.linked : [provider];
   const currentPath = encodeURIComponent(location.pathname + location.search);
   
   const kakaoLinked = linked.includes('kakao');
   const googleLinked = linked.includes('google');
   const icloudLinked = Boolean(me.user.hasICloudCalendar);
   
   let html = '<div class="linked-accounts-list">';
   
   // Google
   html += `<div class="linked-account-item">
    <div class="linked-account-info">
     <b class="google-badge">G</b>
     <span>Google 로그인</span>
    </div>
    ${googleLinked ? '<span class="status-badge connected">연동됨</span>' : '<span class="status-badge">연결되지 않음</span>'}
   </div>
   <div class="linked-account-item"><div class="linked-account-info"><span>Google 캘린더</span></div>
   ${me.user.hasGoogleCalendar ? `<button type="button" class="text-button danger" data-disconnect-google>${googleCalendarDisconnectLabel}</button>` : (me.providers.google ? `<a href="/auth/google?link=true&next=${currentPath}" class="link-btn">${googleCalendarConnectLabel}</a>` : '<span class="status-badge disabled">준비 중</span>')}
   </div>`;

   // Apple iCloud
   const icloudManageLabel = locale === 'en' ? 'Manage' : '연동 관리';
   const icloudConnectLabel = locale === 'en' ? 'Connect' : '연동하기';
   html += `<div class="linked-account-item">
    <div class="linked-account-info">
     <b class="apple-badge-icon" style="width:20px;height:20px;font-size:11px;"></b>
     <span>iCloud 캘린더</span>
    </div>
    ${icloudLinked 
      ? `<button type="button" class="text-button" data-open-integrations="icloud">${icloudManageLabel}</button>` 
      : `<button type="button" class="link-btn" data-open-integrations="icloud">${icloudConnectLabel}</button>`}
   </div>`;
   
   // Kakao
   html += `<div class="linked-account-item">
    <div class="linked-account-info">
     <b class="kakao-badge">●</b>
     <span>카카오 계정</span>
    </div>
    ${kakaoLinked 
      ? '<span class="status-badge connected">연동됨</span>' 
      : (me.providers.kakao ? `<a href="/auth/kakao?link=true&next=${currentPath}" class="link-btn">연동하기</a>` : '<span class="status-badge disabled">준비 중</span>')}
   </div>`;
   
   html += '</div>';
   linkedEl.innerHTML = html;
   linkedEl.insertAdjacentHTML('beforeend',locale==='en'?'<p class="muted small">Disconnecting Calendar keeps your sign-in account and imported calendars. You can delete imported calendars or events directly in Calendar Management.</p>':'<p class="muted small">캘린더 연결을 해제해도 로그인 계정과 이미 가져온 캘린더는 유지돼요. 가져온 캘린더나 일정은 캘린더 관리에서 직접 삭제할 수 있어요.</p>');
  }
 }
}

function getCalendarTitle(){
 if(selectedCalendarIds.size===0)return current?.name||'내 캘린더';
 const selectedList=calendars.filter(c=>selectedCalendarIds.has(c.id));
 const first=selectedList[0]||current;
 if(!first)return '내 캘린더';
 if(selectedCalendarIds.size===1)return first.name;
 return `${first.name} 외 ${selectedCalendarIds.size-1}개`;
}

function calendarIsReadOnly(cal){return !cal||cal.role==='viewer'||Boolean(cal.read_only);}
function defaultCalendar(){return calendars.find(cal=>!calendarIsReadOnly(cal))||null;}

function renderCalendarMetaChips(){
 const selectedList=calendars.filter(c=>selectedCalendarIds.has(c.id));
 if(selectedList.length===0)return '<span class="calendar-meta-empty muted small">선택된 캘린더가 없어요</span>';
 return selectedList.map(c=>`<span class="calendar-meta-chip"><i class="dot ${getCalendarColor(c)}"></i> ${esc(c.name)}</span>`).join(' ');
}

function renderCalendarListItems(isMobile=false){
 return calendars.map(c=>{
  const isSelected=selectedCalendarIds.has(c.id);
  const isCurrent=c.id===current?.id;
  const color=getCalendarColor(c);
  const rowClass=isMobile?'mobile-menu-calendar-row':'calendar-item-row';
  const calAttr=isMobile?`data-more-calendar="${esc(c.slug||c.id)}"`:`data-calendar="${esc(c.slug||c.id)}"`;
  const isGoogle=Boolean(c.is_google||c.name.includes('Google')||c.name.includes('구글'));
  const isICloud=Boolean(c.is_icloud||c.name.includes('iCloud')||c.name.includes('아이클라우드'));
  const providerMark=isICloud?'<svg class="calendar-provider-mark" viewBox="0 0 16 16" aria-hidden="true"><path d="M10.7 1.1c.1 1.5-.9 2.8-2.4 3-.1-1.4.9-2.7 2.4-3ZM12.8 8.2c0 1.4.8 2.3 1.6 2.7-.4 1.1-1.5 3.9-3 3.9-.8 0-1.3-.5-2.2-.5s-1.5.5-2.2.5c-1.5 0-3.5-3.6-3.5-6 0-2.2 1.4-3.8 3.3-3.8 1 0 1.6.5 2.4.5.7 0 1.4-.6 2.5-.5 1 .1 1.9.6 2.4 1.3-.9.5-1.3 1.2-1.3 1.9Z"/></svg>':isGoogle?'<span class="calendar-provider-mark" aria-hidden="true">G</span>':'';
  return `<div class="${rowClass} ${isMobile?(isCurrent?'is-current':''):(isSelected?'is-checked':'')} ${isCurrent?'is-current':''}">
   ${isMobile?'':`<button type="button" class="calendar-check-toggle ${isSelected?'checked':''}" data-toggle-cal="${c.id}" aria-label="${esc(c.name)} 선택 토글" aria-pressed="${isSelected}" title="선택 토글">${isSelected?'✓':''}</button>`}
   <button type="button" class="calendar-color-dot-btn ${color}" data-color-cal-id="${c.id}" aria-label="${esc(c.name)} 색상 변경" title="${isICloud?'iCloud · ':isGoogle?'Google · ':''}색상 변경">${providerMark}</button>
   <button type="button" class="calendar-title-btn" ${calAttr} aria-current="${isCurrent?'page':'false'}" title="${esc(c.name)}">
    <span class="calendar-name-label">${esc(c.name)}</span>
    ${c.role==='owner'?'<small class="owner-pill">나</small>':''}
   </button>
   <button type="button" class="calendar-manage-btn" data-manage-cal="${esc(c.slug||c.id)}" aria-label="${esc(c.name)} 관리" title="캘린더 관리">⚙</button>
  </div>`;
 }).join('');
}

function attachCalendarInteractions(){
 document.querySelectorAll('[data-toggle-cal]').forEach(b=>{
  b.onclick=e=>{
   e.stopPropagation();
   toggleCalendarSelect(b.dataset.toggleCal);
  };
 });
 document.querySelectorAll('[data-color-cal-id]').forEach(b=>{
  b.onclick=e=>{
   e.stopPropagation();
   openColorPicker(b.dataset.colorCalId, b);
  };
 });
 document.querySelectorAll('[data-calendar]').forEach(b=>{
  b.onclick=()=>{
   selectCalendar(b.dataset.calendar);
  };
 });
 document.querySelectorAll('[data-manage-cal]').forEach(b=>{
  b.onclick=e=>{
   e.stopPropagation();
   openCalendarDetails(b.dataset.manageCal);
  };
 });
}

function renderCalendarListUI(){
 const list=$('#calendar-list');
 if(list)list.innerHTML=renderCalendarListItems(false);
 const badge=$('#cal-count-badge');
 if(badge)badge.textContent=`${selectedCalendarIds.size}/${calendars.length}`;
 const chips=$('#calendar-meta-chips');
 if(chips)chips.innerHTML=renderCalendarMetaChips();
 const topTitle=$('.calendar-title');
 if(topTitle){topTitle.textContent=getCalendarTitle();topTitle.title=getCalendarTitle();}
 renderMobileMenuCalendars();
 attachCalendarInteractions();
}

function getCalendarFooterText(){
 const reg=getActiveRegion();
 const regName=getRegionName(reg,locale);
 const tzLabel=formatTimeZoneOptionLabel(getEffectiveTimeZone());
 const weatherPart=isWeatherEnabled()?(locale==='en'?` · Weather: ${getWeatherLocationDisplayName(weatherLocation,'en')}`:` · 날씨: ${getWeatherLocationDisplayName(weatherLocation,'ko')}`):'';
 if(reg==='none')return (locale==='en'?`Time zone · ${tzLabel} · No holidays`:`표시 시간대 · ${tzLabel} · 공휴일 없음`)+weatherPart;
 return (locale==='en'?`Time zone · ${tzLabel} · Holidays: ${regName}`:`표시 시간대 · ${tzLabel} · 공휴일: ${regName}`)+weatherPart;
}

const settingsSections={
 calendars:{title:'캘린더 관리',description:'함께 쓰는 캘린더와 연결된 외부 캘린더를 관리하세요.'},
 ai:{title:'AI 연결 (MCP)',description:'Claude 같은 AI 앱에서 내 캘린더를 보고 관리할 수 있게 연결하세요.'},
 icloud:{title:'iCloud 캘린더 연동',description:'Apple 캘린더의 일정을 모아에서도 편하게 확인하세요.'},
 migrate:{title:'캘린더 모으기',description:'여러 캘린더의 일정을 기존 모아 캘린더로 가져오세요.'},
 google:{title:'Google 캘린더 가져오기',description:'원하는 기간의 일정을 새 캘린더로 가져오세요.'},
 account:{title:'계정 및 프로필',description:'함께하는 사람들에게 보이는 내 이름과 연결된 계정을 관리하세요.'},
 preferences:{title:'언어 및 지역',description:'익숙한 언어와 지역으로 캘린더를 사용하세요.'},
 sessions:{title:'함께 보는 세션',description:'현재 캘린더에 접속 중인 기기와 참여자를 확인하세요.'},
 workspaces:{title:'워크스페이스 관리',description:'팀 멤버를 초대하고 관리자 · 멤버 · 게스트 역할을 관리하세요.'},
 calendar:{title:'캘린더 상세 설정',description:'캘린더 이름, 색상과 참여 권한을 관리하세요.'}
};
let settingsReturnPath='/',loginDevices=null,aiConnections=null;
const isSettingsRoute=()=>/^\/settings(?:\/|$)/.test(location.pathname);
const isSettingsPanel=section=>!$('#settings-page').hidden&&!$(`[data-settings-panel="${section}"]`).hidden;

function initializeSettingsPage(){
 document.querySelectorAll('[data-settings-mount]').forEach(mount=>{
  const source=document.getElementById(mount.dataset.settingsMount);
  while(source.firstChild)mount.append(source.firstChild);
  source.remove();
 });
 $('#settings-preferences-mount').append($('#language-settings'));
 // Profile calendar choices belong in Calendar Management.
 $('#mobile-profile-calendars').closest('section').hidden=true;
 $('[data-profile-action="create"]').hidden=true;
 document.querySelectorAll('[data-settings-icon]').forEach(el=>{
  const kind=el.dataset.settingsIcon;
  const extra={ai:'<path d="M11 3.5 12.9 9l5.6 2-5.6 2L11 18.5 9.1 13l-5.6-2 5.6-2ZM18.5 15.5v5M16 18h5"/>',cloud:'<path d="M7 18a5 5 0 1 1 1-10 6 6 0 0 1 11 3 3.5 3.5 0 0 1-1 7Z"/>',import:'<path d="M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"/>',preferences:'<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>'};
  el.innerHTML=extra[kind]?`<svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${extra[kind]}</svg>`:navIcon(kind);
 });
 $('#settings-page').addEventListener('click',e=>{
  const link=e.target.closest('[data-settings-section],[data-settings-return]');
  if(link&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){
   e.preventDefault();
   if(link.hasAttribute('data-settings-return')){returnToCalendar();return;}
   openSettingsPage(link.dataset.settingsSection);return;
  }
  if(e.target.closest('[data-settings-create],[data-profile-action="create"]'))$('#create-dialog').showModal();
  if(e.target.closest('[data-profile-action="logout"]'))$('#logout').click();
  if(e.target.closest('[data-profile-action="delete-account"]'))handleDeleteAccount();
  const calendarButton=e.target.closest('[data-profile-calendar]');
  if(calendarButton)openCalendarDetails(calendarButton.dataset.profileCalendar);
 });
 $('#settings-mobile-navigation').onchange=e=>openSettingsPage(e.target.value);
 $('#icloud-password-toggle').onclick=e=>{
  const input=$('#icloud-password-input'),show=input.type==='password';
  input.type=show?'text':'password';
  e.currentTarget.textContent=show?'숨기기':'표시';
  e.currentTarget.setAttribute('aria-pressed',String(show));
  e.currentTarget.setAttribute('aria-label',show?'앱 암호 숨기기':'앱 암호 표시');
 };
 initializePushSettings();
 loginDevices=createLoginDevices({root:$('#login-devices-section'),api,toast,locale,esc});
 aiConnections=createAiConnections({root:$('#ai-connections-section'),api,toast,locale,esc});
}

function openSettingsPage(section='calendars',updateUrl=true,calendarIdent=''){
 if(!me?.user)return;
 if(!settingsSections[section])section='calendars';
 if(!isSettingsRoute()||settingsReturnPath==='/')settingsReturnPath=current?'/'+(current.slug||current.id):'/';
 const path=section==='calendar'?'/settings/calendars/'+encodeURIComponent(calendarIdent):'/settings/'+section;
 if(updateUrl&&location.pathname!==path)history.pushState({settings:section},'',path);
 app.hidden=true;$('#settings-page').hidden=false;
 document.body.classList.add('settings-open');
 document.querySelectorAll('[data-settings-panel]').forEach(panel=>panel.hidden=panel.dataset.settingsPanel!==section);
 const navSection=section==='calendar'?'calendars':section;
 document.querySelectorAll('#settings-navigation [data-settings-section]').forEach(link=>{
  if(link.dataset.settingsSection===navSection)link.setAttribute('aria-current','page');
  else link.removeAttribute('aria-current');
 });
 $('#settings-mobile-navigation').value=navSection;
 const meta=settingsSections[section];
 $('#settings-page-title').textContent=meta.title;
 $('#settings-page-description').textContent=meta.description;
 document.title=meta.title+' · 모아 캘린더';
 $('#settings-user-name').textContent=me.user.name;
 $('#settings-user-avatar').textContent=me.user.name.slice(0,1);
 $('#settings-calendar-count').textContent=locale==='en'?`${calendars.length} calendars`:`총 ${calendars.length}개 캘린더`;
 document.querySelectorAll('[data-settings-return]').forEach(link=>link.href=settingsReturnPath);
 if(section==='calendars')loadSettingsCalendars();
 if(section==='icloud'){
  $('#icloud-connect-error').textContent='';$('#icloud-sync-status-msg').textContent='';
  switchIntegrationTab('icloud');loadCalendarIntegrations();
 }
 if(section==='ai')aiConnections?.load();
 if(section==='account'){
  loginDevices?.load();
  renderMobileProfile();updateWeatherSettingsUI();$('#profile-name-input').value=me.user.name;$('#profile-name-error').textContent='';
 }
 if(section==='google')prepareGoogleImport();
 if(section==='migrate')loadMigrationSources();
 if(section==='workspaces')loadWorkspaceSettings();
 if(section==='preferences'){updateUserTimezoneSettingsUI();updatePushSettingsUI();updateWeatherSettingsUI();}
 window.scrollTo(0,0);
 $('#settings-page-title').focus({preventScroll:true});
}

function closeSettingsPage(){
 const page=$('#settings-page');
 if(!page||page.hidden)return;
 page.hidden=true;app.hidden=false;
 document.body.classList.remove('settings-open');
 document.title=locale==='en'?'Moa Calendar | Real-time shared calendar':'모아 캘린더 | 함께 쓰는 실시간 공유 캘린더';
 // Do not retain a typed credential after leaving Settings.
 $('#icloud-password-input').value='';
 $('#icloud-password-input').type='password';
 $('#icloud-password-toggle').textContent=locale==='en'?'Show':'표시';
 $('#icloud-password-toggle').setAttribute('aria-pressed','false');
 $('#icloud-password-toggle').setAttribute('aria-label',locale==='en'?'Show app password':'앱 암호 표시');
}

function restoreSettingsRoute(){
 const parts=location.pathname.split('/').filter(Boolean);
 if(parts[1]==='calendars'&&parts[2]){
  const ident=decodeURIComponent(parts[2]);
  if(calendars.some(c=>c.id===ident||c.slug===ident)){openCalendarDetails(ident,false);return;}
 }
 openSettingsPage(parts[1]||'calendars',false);
}

async function returnToCalendar(){
 closeSettingsPage();
 if(current){
  setCalendarWorkspace('calendar');
  await selectCalendar(current.id,false);
 }else{
  if(location.pathname!=='/')history.pushState({},'','/');
  renderShell();renderCalendar();
 }
 $(mobileCalendar.matches?'#mobile-more-trigger':'#sidebar-settings-trigger')?.focus({preventScroll:true});
}

function renderShell(){
 const workspaceClass=`workspace ${sidebarCollapsed?'sidebar-collapsed':''} ${rightCollapsed?'right-collapsed':''}`.trim();
 app.innerHTML=`<div class="${workspaceClass}" id="workspace-root">
  <aside class="sidebar" id="main-sidebar" aria-label="캘린더 메뉴">
  <button class="side-open-btn left" id="open-sidebar-btn" title="왼쪽 메뉴 펼치기" aria-label="왼쪽 메뉴 펼치기" aria-controls="main-sidebar" aria-expanded="false">›</button>
   <button class="mobile-panel-toggle" id="mobile-sidebar-toggle" aria-controls="sidebar-content" aria-expanded="${!sidebarCollapsed}"><span><span class="brand-mark" aria-hidden="true">m</span> 캘린더 메뉴</span><span class="panel-toggle-hint">${sidebarCollapsed?'펼치기':'접기'} <span aria-hidden="true">${sidebarCollapsed?'⌄':'⌃'}</span></span></button>
   <div class="sidebar-content" id="sidebar-content">
   <a class="brand sidebar-brand" href="/"><span class="brand-mark">m</span><span class="sidebar-brand-name">모아</span></a>
   <button class="panel-arrow-btn panel-edge-toggle left-toggle" id="collapse-sidebar-btn" title="왼쪽 메뉴 접기" aria-label="왼쪽 메뉴 접기" aria-controls="main-sidebar" aria-expanded="true">‹</button>
   <button class="primary full" id="new-event">＋ 일정 만들기</button>
   <button class="secondary full schedule-share-trigger-btn" id="open-schedule-share-btn" type="button"><span aria-hidden="true">↗</span> 일정 공유 링크</button>
   <button class="secondary full schedule-share-trigger-btn" id="open-poll-btn" type="button"><span aria-hidden="true">🗳️</span> 약속 시간 투표</button>
   <div class="nav-caption">MY SPACE</div>
   <div class="sidebar-space-nav" role="group" aria-label="작업 공간 전환">
    <button type="button" class="sidebar-space-btn ${boardInbox.getWorkspaceMode()==='calendar'?'nav-active active':''}" data-workspace-mode="calendar" aria-pressed="${boardInbox.getWorkspaceMode()==='calendar'}">${navIcon('calendar',16)}<span>Calendar</span></button>
    <button type="button" class="sidebar-space-btn ${boardInbox.getWorkspaceMode()==='todo'?'nav-active active':''}" data-workspace-mode="todo" aria-pressed="${boardInbox.getWorkspaceMode()==='todo'}">${navIcon('todo',16)}<span>To Do List</span></button>
    <button type="button" class="sidebar-space-btn ${boardInbox.getWorkspaceMode()==='board'?'nav-active active':''}" data-workspace-mode="board" aria-pressed="${boardInbox.getWorkspaceMode()==='board'}">${navIcon('board',16)}<span>Task</span></button>
    <button type="button" class="sidebar-space-btn" data-workspace-mode="wiki">${navIcon('wiki',16)}<span>Wiki</span></button>
    <button type="button" class="sidebar-space-btn sidebar-inbox-btn" id="open-inbox-sidebar-btn"><span aria-hidden="true">✉</span> <span>쪽지함</span><span class="inbox-unread-badge" data-inbox-unread-badge ${boardInbox.getUnreadCount()>0?'':'hidden'}>${boardInbox.getUnreadCount()}</span></button>
   </div>
   <div class="calendar-heading"><span>내 캘린더 <span class="calendar-count-badge" id="cal-count-badge">${selectedCalendarIds.size}/${calendars.length}</span></span><button class="icon" id="new-calendar" aria-label="새 캘린더 만들기"><span aria-hidden="true">＋</span><span class="calendar-create-label">새 캘린더 만들기</span></button></div>
   <div id="calendar-list">${renderCalendarListItems(false)}</div>
   <div class="profile sidebar-profile"><span class="avatar">${esc((me?.user?.name||'').slice(0,1))}</span><span>${esc(me?.user?.name||'내 계정')}<small>${me?.demo&&me?.user?.id?.startsWith('demo:')?'체험 계정':'나의 계정'}</small></span><button class="icon sidebar-settings-trigger" id="sidebar-settings-trigger" aria-label="설정" title="설정" aria-controls="settings-page"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button><button class="icon" id="logout" aria-label="로그아웃" title="로그아웃">↪</button></div>
   </div>
  </aside>
  <main class="main">
   <header class="topbar">
    <div class="calendar-title-group">
     <h1 class="calendar-title" title="${esc(getCalendarTitle())}">${esc(getCalendarTitle())}</h1>
    </div>
    <div class="topbar-actions">
     <button type="button" class="topbar-board-toggle ${boardInbox.getWorkspaceMode()==='board'?'active':''}" id="topbar-board-toggle" data-workspace-mode="board" aria-pressed="${boardInbox.getWorkspaceMode()==='board'}" title="Task">${navIcon('board',16)}<span>Task</span></button>
     <button type="button" class="topbar-inbox-trigger" id="topbar-inbox-trigger" aria-label="쪽지함" title="쪽지함"><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m3.5 6.5 8.5 6 8.5-6"/></svg><span class="topbar-inbox-label">쪽지함</span><span class="inbox-unread-badge" data-inbox-unread-badge ${boardInbox.getUnreadCount()>0?'':'hidden'}>${boardInbox.getUnreadCount()}</span></button>
     <button class="secondary" id="share" hidden aria-label="초대 링크 및 캘린더 주소 공유"><span aria-hidden="true">↗</span><span class="share-label-desktop">초대 / 주소 공유</span><span class="share-label-mobile">초대·공유</span></button>
     <button class="mobile-feedback-trigger" id="mobile-feedback-trigger" type="button" aria-label="기능 개선 · 버그 제보" title="기능 개선 · 버그 제보"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg></button>
     <button class="mobile-search-trigger" id="mobile-search-trigger" type="button" aria-label="일정 검색" aria-controls="calendar-search" aria-expanded="false"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></button>
     <button class="mobile-more-trigger" id="mobile-more-trigger" type="button" aria-label="설정 페이지 열기" aria-controls="settings-page"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button>
    </div>
   </header>
   <div class="workspace-body">
    <section class="calendar-section">
     <div id="offline-banner" class="offline-banner" role="status" aria-live="polite" ${typeof navigator!=='undefined'&&navigator.onLine===false?'':'hidden'}>📡 ${tr('오프라인 상태입니다. 최근 동기화된 일정을 읽기 전용으로 표시하고 있어요.')}</div>
     ${sandboxMode?`<div class="sandbox-banner" id="sandbox-banner" role="region" aria-label="${tr('체험 모드')}"><div class="sandbox-banner-copy"><span class="sandbox-banner-badge">${tr('체험 모드')}</span><span>${tr('체험 모드로 둘러보는 중이에요. 추가한 일정은 로그인하면 자동으로 저장됩니다.')}</span></div><div class="sandbox-banner-actions"><button type="button" class="primary" id="sandbox-signup-btn">${tr('3초 만에 로그인하고 저장하기')}</button></div></div>`:''}
     <div class="calendar-toolbar">
      <div class="calendar-heading-block">
       <div class="month-heading"><h2 id="month-title"></h2><div class="dday-widget-bar" id="dday-widget-bar" role="region" aria-label="D-Day 위젯" hidden></div><button type="button" class="mobile-create-action" id="mobile-create-event" aria-label="선택한 날짜에 새 일정 만들기"><span aria-hidden="true">＋</span></button></div>
       <div class="calendar-view-controls">
        <button class="today-button" id="today">오늘</button>
        <div class="view-mode-group" role="tablist" aria-label="캘린더 보기 형식"><button class="view-btn ${viewMode==='day'?'active':''}" data-view="day" role="tab" aria-selected="${viewMode==='day'}">일간</button><button class="view-btn ${viewMode==='week'?'active':''}" data-view="week" role="tab" aria-selected="${viewMode==='week'}">주간</button><button class="view-btn ${viewMode==='month'?'active':''}" data-view="month" role="tab" aria-selected="${viewMode==='month'}">월간</button></div>
        ${viewMode==='week'?`<button type="button" class="free-slots-toggle" id="toggle-free-slots" aria-pressed="${showFreeSlots}">${tr('빈 시간 보기')}</button>`:''}
        <div class="month-nav" role="group" aria-label="달력 기간 이동"><button class="icon" id="prev" aria-label="이전 기간"><span aria-hidden="true">‹</span></button><button class="icon" id="next" aria-label="다음 기간"><span aria-hidden="true">›</span></button></div>
       </div>
      </div>
      
      <button type="button" class="calendar-feedback-btn" id="calendar-feedback-btn" aria-label="기능 개선 · 버그 제보" title="기능 개선 · 버그 제보"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg><span>의견 · 버그 제보</span></button>
     </div>
     <div class="assignee-view-actions" id="assignee-view-actions" hidden><button type="button" class="secondary" id="toggle-assignee-lanes" aria-pressed="false">${laneCopy.toggle}</button></div>
     <form id="quick-add-form" class="quick-add-form ${quickAddOpen?'is-open':''}" autocomplete="off">
      <label class="sr-only" for="quick-add-input">${tr('빠른 일정 추가')}</label>
      <div class="quick-add-row">
       <input id="quick-add-input" type="text" maxlength="160" placeholder="${tr('예: 내일 오후 7시 @강남역 저녁약속 #약속 (단축키 Q)')}">
       <button type="submit" class="primary" id="quick-add-submit">${tr('빠른 등록')}</button>
      </div>
      <div id="quick-add-preview" class="quick-add-preview" hidden aria-live="polite"></div>
      <p class="quick-add-hint" id="quick-add-hint" ${(()=>{try{return localStorage.getItem('moa_quick_add_used')==='1'?'hidden':''}catch{return ''}})()}>💡 ${tr('날짜 · 시간 · @장소 · #태그를 자연스럽게 적으면 알아서 채워져요. 예: 금요일 저녁 7시 @홍대 생일파티 #약속')}</p>
     </form>
     <div class="calendar-meta"><span id="calendar-meta-chips">${renderCalendarMetaChips()}</span><button type="button" id="calendar-tz-badge" class="calendar-tz-badge" hidden aria-label="시간대 설정"></button><button type="button" class="quick-add-toggle" id="quick-add-toggle" aria-controls="quick-add-form" aria-expanded="${quickAddOpen}">${tr('빠른 입력')}</button><span id="sync-status" role="status">연결 중</span></div>
     <div id="task-board-view" class="task-board-view" hidden></div>
     <section id="wiki-view" hidden></section>
     <div id="calendar"></div>
     <div class="calendar-footer"><span>${getCalendarFooterText()}</span></div>
    </section>
    <aside class="right-panel" id="details-panel" aria-label="캘린더 정보">
  <button class="side-open-btn right" id="open-right-btn" title="오른쪽 패널 펼치기" aria-label="오른쪽 패널 펼치기" aria-controls="details-panel" aria-expanded="false">‹</button>
     <button class="mobile-panel-toggle" id="mobile-right-toggle" aria-controls="right-panel-content" aria-expanded="${!rightCollapsed}"><span id="mobile-agenda-summary">선택한 날짜의 일정</span><span class="panel-toggle-hint">${rightCollapsed?'펼치기':'접기'} <span aria-hidden="true">${rightCollapsed?'⌄':'⌃'}</span></span></button>
     <div class="right-panel-content" id="right-panel-content">
     <button class="panel-arrow-btn panel-edge-toggle right-toggle" id="collapse-right-btn" title="오른쪽 패널 접기" aria-label="오른쪽 패널 접기" aria-controls="details-panel" aria-expanded="true">›</button>
     <div class="right-panel-toolbar" id="right-panel-toolbar">
      <div class="calendar-search" id="calendar-search"><label class="sr-only" for="event-search">일정 검색</label><input id="event-search" type="search" placeholder="일정 검색" autocomplete="off"><div id="event-search-results" class="event-search-results" hidden></div></div>
      <button type="button" class="desktop-settings-trigger secondary" id="desktop-settings-trigger" aria-label="캘린더 설정 열기" aria-controls="settings-page"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m10 3-.7 2.4-2 .9L5 5.6 3 9l1.8 1.7v2.6L3 15l2 3.4 2.3-.7 2 .9L10 21h4l.7-2.4 2-.9 2.3.7 2-3.4-1.8-1.7v-2.6L21 9l-2-3.4-2.3.7-2-.9L14 3Z"/><circle cx="12" cy="12" r="3"/></svg><span>설정</span></button>
     </div>
     <section id="monthly-items" class="monthly-items ${monthlyCollapsed?'collapsed':''}" aria-labelledby="monthly-items-heading"></section>
     <section id="money-summary" class="monthly-items money-summary" aria-labelledby="money-summary-heading" hidden></section>
     <section class="presence-card">
      <div class="section-title"><h3>지금 함께 보는 중</h3><span id="session-count" class="count">0</span></div>
      <p class="muted small">이 캘린더에 접속한 세션이에요.</p>
      <div id="presence-list"></div>
     </section>
     <section class="activity-feed-card" id="activity-feed-card" hidden aria-label="최근 활동">
      <div class="section-title"><h3>최근 활동</h3></div>
      <div id="activity-feed-list" class="activity-feed-list"></div>
     </section>
     <section class="agenda">
      <div class="section-title"><h3 id="agenda-date"></h3><button class="icon" id="agenda-add" aria-label="선택한 날짜에 일정 추가">＋</button></div>
      <p class="muted small" id="agenda-count"></p>
      <div id="agenda-list"></div>
     </section>
     <button type="button" id="agenda-wiki" class="secondary">${locale==='en'?'Open Wiki for this date':locale==='ja'?'選択日のWikiを開く':'선택한 날짜의 Wiki 열기'}</button>
     </div>
    </aside>
   </div>
  </main>
  <nav class="mobile-bottom-nav" aria-label="모바일 하단 메뉴">
   <button type="button" data-workspace-mode="calendar" aria-pressed="${boardInbox.getWorkspaceMode()==='calendar'}">${navIcon('calendar')}<span>Calendar</span></button>
   <button type="button" data-workspace-mode="todo" aria-pressed="${boardInbox.getWorkspaceMode()==='todo'}">${navIcon('todo')}<span>To Do</span></button>
   <button type="button" data-workspace-mode="board" aria-pressed="${boardInbox.getWorkspaceMode()==='board'}">${navIcon('board')}<span>Task</span></button>
   <button type="button" data-workspace-mode="wiki">${navIcon('wiki')}<span>Wiki</span></button>
   <button type="button" id="mobile-inbox-trigger" class="mobile-inbox-trigger">${navIcon('inbox')}<span>쪽지함</span><span class="inbox-unread-badge mobile-nav-badge" data-inbox-unread-badge ${boardInbox.getUnreadCount()>0?'':'hidden'}>${boardInbox.getUnreadCount()}</span></button>
   <button type="button" id="mobile-sessions-trigger" aria-controls="settings-page">${navIcon('sessions')}<span>접속 <span id="mobile-nav-session-count">0</span></span></button>
   <button type="button" id="mobile-profile-trigger" aria-controls="settings-page">${navIcon('profile')}<span>마이페이지</span></button>
  </nav>
 </div>`;

 $('#agenda-wiki').onclick=()=>openWikiPage(selected);
 $('#new-calendar').onclick=()=>{if(sandboxMode){toast(tr('공유 기능과 설정은 로그인 후 바로 사용할 수 있어요!'));return;}$('#create-dialog').showModal();};
 $('#open-schedule-share-btn').onclick=()=>{if(sandboxMode){toast(tr('공유 기능과 설정은 로그인 후 바로 사용할 수 있어요!'));return;}openScheduleShareDialog();};
 $('#open-poll-btn').onclick=()=>{if(sandboxMode){toast(tr('공유 기능과 설정은 로그인 후 바로 사용할 수 있어요!'));return;}openPollDialog();};
 $('#toggle-free-slots')?.addEventListener('click',()=>{showFreeSlots=!showFreeSlots;renderShell();renderCalendar();});
 $('#toggle-assignee-lanes').onclick=()=>{showAssigneeLanes=!showAssigneeLanes;renderCalendar();};
 if($('#sandbox-signup-btn'))$('#sandbox-signup-btn').onclick=()=>exitSandboxToLogin();
 attachQuickAddHandlers();
 $('#quick-add-toggle').onclick=()=>setQuickAddOpen(!quickAddOpen);
 $('#new-event').onclick=()=>openEvent(null);
 $('#mobile-create-event').onclick=()=>openEvent(null);
 $('#agenda-add').onclick=()=>openEvent(null);
 $('#event-search').oninput=renderEventSearch;
 $('#mobile-search-trigger').onclick=()=>setMobileSearchOpen(!$('#calendar-search').classList.contains('is-open'));
 $('#mobile-feedback-trigger').onclick=()=>openFeedbackDialog();
 $('#calendar-feedback-btn').onclick=()=>openFeedbackDialog();
 $('#event-search').onkeydown=e=>{if(e.key==='Escape'&&mobileCalendar.matches){setMobileSearchOpen(false);$('#mobile-search-trigger').focus();}};
 $('#event-form').elements.reminder_enabled.onchange=async e=>{
  $('#event-form').elements.reminder_minutes.disabled=!e.target.checked;
  if(e.target.checked&&!window.MoaAndroidBridge&&!window.MoaMacBridge&&'Notification' in window&&Notification.permission==='default'){
   try{await Notification.requestPermission();}catch{}
  }
 };
 $('#event-form').elements.reminder_minutes.disabled=true;
 $('#event-search-results').onclick=e=>{
  const monthlyRow=e.target.closest('[data-search-monthly]');
  if(monthlyRow){
   const item=monthlyItems.find(item=>item.id===monthlyRow.dataset.searchMonthly);if(!item)return;
   month=new Date(`${item.month}-01T12:00:00`);selected=`${item.month}-01`;
   $('#event-search-results').hidden=true;
   if(mobileCalendar.matches)setMobileSearchOpen(false);
   renderCalendar();openMonthlyItem(item);return;
  }
  const row=e.target.closest('[data-search-event]'); if(!row)return;
  const event=events.find(item=>item.id===row.dataset.searchEvent); if(!event)return;
  selected=event.start.slice(0,10); month=new Date(`${selected}T12:00:00`); $('#event-search-results').hidden=true;
  if(mobileCalendar.matches)setMobileSearchOpen(false);
  if(viewMode==='month')viewMode='day'; renderCalendar(); openEvent(event,null,null);
 };
 $('#share').disabled=!current||!(current.role==='owner'||current.can_share_links);
 $('#share').onclick=()=>{
  if(sandboxMode){toast(tr('공유 기능과 설정은 로그인 후 바로 사용할 수 있어요!'));return;}
  openShareDialog();
 };
 $('#logout').onclick=async()=>{
  if(sandboxMode){exitSandboxToLogin();return;}
  try{
   localStorage.removeItem('moa_cached_me');
   localStorage.removeItem('moa_cached_calendars');
  }catch{}
  await api('/auth/logout','POST',{});
  connection?.close();
  await boot();
 };
 $('#mobile-menu-account').textContent=me?.user?.name||'';
 $('#mobile-more-trigger').onclick=()=>{if(sandboxMode){exitSandboxToLogin();return;}openSettingsPage('calendars');};
 $('#desktop-settings-trigger').onclick=()=>{if(sandboxMode){exitSandboxToLogin();return;}openSettingsPage('calendars');};
 $('#sidebar-settings-trigger').onclick=()=>$('#desktop-settings-trigger').click();
 $('#mobile-sessions-trigger').onclick=()=>{if(sandboxMode){toast(tr('공유 기능과 설정은 로그인 후 바로 사용할 수 있어요!'));return;}openSettingsPage('sessions');};
 $('#mobile-profile-trigger').onclick=()=>{if(sandboxMode){exitSandboxToLogin();return;}openSettingsPage('account');};
 attachCalendarInteractions();
 $('#cal-count-badge')?.addEventListener('click',toggleSelectAll);

 updateSidebarState=(collapsed)=>{
  sidebarCollapsed=collapsed;
  localStorage.setItem('moa_sidebar_collapsed',String(collapsed));
  $('#workspace-root')?.classList.toggle('sidebar-collapsed',collapsed);
  $('#open-sidebar-btn')?.setAttribute('aria-expanded',String(!collapsed));
  $('#collapse-sidebar-btn')?.setAttribute('aria-expanded',String(!collapsed));
  $('#mobile-sidebar-toggle')?.setAttribute('aria-expanded',String(!collapsed));
  $('#mobile-sidebar-toggle .panel-toggle-hint').innerHTML=`${collapsed?'펼치기':'접기'} <span aria-hidden="true">${collapsed?'⌄':'⌃'}</span>`;
 };

 updateRightState=(collapsed)=>{
  rightCollapsed=collapsed;
  localStorage.setItem('moa_right_collapsed',String(collapsed));
  $('#workspace-root')?.classList.toggle('right-collapsed',collapsed);
  $('#open-right-btn')?.setAttribute('aria-expanded',String(!collapsed));
  $('#collapse-right-btn')?.setAttribute('aria-expanded',String(!collapsed));
  $('#mobile-right-toggle')?.setAttribute('aria-expanded',String(!collapsed));
  $('#mobile-right-toggle .panel-toggle-hint').innerHTML=`${collapsed?'펼치기':'접기'} <span aria-hidden="true">${collapsed?'⌄':'⌃'}</span>`;
 };

 $('#mobile-sidebar-toggle').onclick=()=>updateSidebarState(!sidebarCollapsed);
 $('#mobile-right-toggle').onclick=()=>updateRightState(!rightCollapsed);
 $('#collapse-sidebar-btn').onclick=()=>updateSidebarState(true);
 $('#open-sidebar-btn').onclick=()=>updateSidebarState(false);
 $('#collapse-right-btn').onclick=()=>updateRightState(true);
 $('#open-right-btn').onclick=()=>updateRightState(false);

 $('#prev').onclick=()=>movePeriod(-1);
 $('#next').onclick=()=>movePeriod(1);
 $('#today').onclick=()=>{
  const key=todayKey();
  const now=dateFromKey(key);
  month=new Date(now.getFullYear(),now.getMonth(),1);
  selected=key;
  renderCalendar();
 };
 if($('#calendar-tz-badge'))$('#calendar-tz-badge').onclick=()=>openSettingsPage('preferences');

 document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{
  if(boardInbox.getWorkspaceMode()!=='calendar')setCalendarWorkspace('calendar');
  setViewMode(b.dataset.view);
 });
 document.querySelectorAll('.sidebar-space-btn[data-workspace-mode],.mobile-bottom-nav [data-workspace-mode]').forEach(btn=>{
  btn.onclick=()=>setCalendarWorkspace(btn.dataset.workspaceMode);
 });
 if($('#topbar-board-toggle'))$('#topbar-board-toggle').onclick=()=>{
  setCalendarWorkspace(boardInbox.getWorkspaceMode()==='board'?'calendar':'board');
 };
 if($('#open-inbox-sidebar-btn'))$('#open-inbox-sidebar-btn').onclick=()=>boardInbox.openInboxDialog('inbox');
 if($('#topbar-inbox-trigger'))$('#topbar-inbox-trigger').onclick=()=>boardInbox.openInboxDialog('inbox');
 if($('#mobile-inbox-trigger'))$('#mobile-inbox-trigger').onclick=()=>boardInbox.openInboxDialog('inbox');
 if($('#settings-feedback-btn'))$('#settings-feedback-btn').onclick=()=>openFeedbackDialog();
 boardInbox.initTaskCardDialogListeners();
 boardInbox.syncWorkspaceModeUI();
 if(['board','todo'].includes(boardInbox.getWorkspaceMode()))boardInbox.loadTaskBoard();

 renderCalendar();
}

function setViewMode(mode){
 if(!['day','week','month'].includes(mode))return;
 viewMode=mode;
 document.querySelectorAll('.view-btn').forEach(btn=>{
  const active=btn.dataset.view===mode;
  btn.classList.toggle('active',active);
  btn.setAttribute('aria-selected',active);
 });
 renderCalendar();
}

function movePeriod(n){
 if(viewMode==='month'){
  month=new Date(month.getFullYear(),month.getMonth()+n,1);
  selected=dateKey(month);
 }else if(viewMode==='week'){
  const cur=new Date(`${selected}T12:00:00`);
  cur.setDate(cur.getDate()+(n*7));
  selected=dateKey(cur);
  month=new Date(cur.getFullYear(),cur.getMonth(),1);
 }else if(viewMode==='day'){
  const cur=new Date(`${selected}T12:00:00`);
  cur.setDate(cur.getDate()+n);
  selected=dateKey(cur);
  month=new Date(cur.getFullYear(),cur.getMonth(),1);
 }
 renderCalendar();
}

// Scrolling past either end of the month view moves to the neighbouring month.
initMonthScroll({
 isActive:()=>Boolean(current)&&viewMode==='month'&&Boolean($('#calendar .month-grid')?.getClientRects().length)&&!document.querySelector('dialog[open]'),
 getSection:()=>fillCalendar.matches?document.querySelector('.calendar-section'):null,
 getLabel:dir=>new Date(month.getFullYear(),month.getMonth()+dir,1).toLocaleDateString(locale,{year:'numeric',month:'long'}),
 onMove:movePeriod,
});

async function selectCalendar(ident,updateUrl=true){
 const target=calendars.find(c=>c.id===ident||c.slug===ident);
 if(!target)return;
 if(updateUrl)closeSettingsPage();
 connected=false;sessions=[];dateNotes.clear();monthNotes.clear();notesRequest++;monthNotesRequest++;
 current=target;
 selectedCalendarIds.add(current.id);
 saveSelectedCalendars();
 sessionStorage.setItem('calendar',current.id);
 if(updateUrl)updateCalendarAddress(boardInbox.getWorkspaceMode());
 renderShell();
 renderCalendar();
 const loadPromise=(async ()=>{
  try{
   await loadAllSelectedEvents();
   renderCalendar();
   await loadDateNotes();
   await loadMonthNotes();
   if(typeof loadCalendarActivities==='function')loadCalendarActivities().catch(()=>{});
   if(['board','todo'].includes(boardInbox.getWorkspaceMode()))boardInbox.loadTaskBoard().catch(()=>{});
   renderSelectedDate();
   syncCalendarStreams();
  }catch(e){toast(e.message);}
 })();
 return loadPromise;
}

async function toggleCalendarSelect(calId){
 if(selectedCalendarIds.has(calId)){
  selectedCalendarIds.delete(calId);
 }else{
  selectedCalendarIds.add(calId);
  if(!current||!selectedCalendarIds.has(current.id)){
   const target=calendars.find(c=>c.id===calId);
   if(target)current=target;
  }
 }
 saveSelectedCalendars();
 renderCalendarListUI();
 renderCalendar();
 const loadPromise=(async ()=>{
  try{
   await loadAllSelectedEvents();
   renderCalendar();
   syncCalendarStreams();
  }catch(e){toast(e.message);}
 })();
 return loadPromise;
}

async function toggleSelectAll(){
 if(selectedCalendarIds.size>0){
  selectedCalendarIds=new Set();
 }else{
  selectedCalendarIds=new Set(calendars.map(c=>c.id));
 }
 saveSelectedCalendars();
 renderCalendarListUI();
 try{
  await loadAllSelectedEvents();
  renderCalendar();
  syncCalendarStreams();
 }catch(e){toast(e.message);}
}

async function loadAllSelectedEvents(){
 const request=++eventLoadRequest;
 const targetCalendars=calendars.filter(c=>selectedCalendarIds.has(c.id));
 if(targetCalendars.length===0){
  events=[];
  monthlyItems=[];monthlyLoadError=false;monthlyLoading=false;
  return;
 }
 const results=await Promise.all(targetCalendars.map(async cal=>{
  try{
   const [eventResult,monthlyResult]=await Promise.allSettled([api(`/api/calendars/${cal.id}/events`),api(`/api/calendars/${cal.id}/monthly-items`)]);
   const list=eventResult.status==='fulfilled'?eventResult.value:[];
   const calColor=getCalendarColor(cal);
   const tz=getEffectiveTimeZone();
   return {monthly:monthlyResult.status==='fulfilled'?monthlyResult.value:[],monthlyError:monthlyResult.status==='rejected',events:list.map(ev=>({
    ...projectEventToTimeZone(ev,tz),
    calendar_id:cal.id,
    calendar_name:cal.name,
    calendar_color:calColor,
    calendar_role:cal.role
   }))};
  }catch(err){
   console.error(`이벤트 로드 실패 (${cal.name}):`,err);
   return {events:[],monthly:[],monthlyError:true};
  }
 }));
 if(request!==eventLoadRequest)return;
 events=results.flatMap(result=>result.events);
 if(selectedEvent)selectedEvent=events.find(e=>e.id===selectedEvent.id)||null;
 monthlyItems=results.flatMap(result=>result.monthly);
 monthlyLoadError=results.some(result=>result.monthlyError);monthlyLoading=false;
 scheduleBrowserReminders();
}

function syncCalendarStreams(){
 if(sandboxMode){
  connected=true;
  sessions=[{id:'sandbox-self',name:tr('체험 모드'),joined:new Date().toISOString(),is_current:true,can_end:false}];
  renderPresence();
  return;
 }
 const activeIds=new Set(selectedCalendarIds);
 if(current)activeIds.add(current.id);
 for(const [calId, stream] of calendarStreams.entries()){
  if(!activeIds.has(calId)){
   stream.close();
   calendarStreams.delete(calId);
  }
 }
 for(const calId of activeIds){
  if(calendarStreams.has(calId))continue;
  const isPrimary=calId===current?.id;
  try{
   const stream=new EventSource(`/api/calendars/${calId}/stream`);
   calendarStreams.set(calId,stream);
   stream.onopen=()=>{
    if(isPrimary){connected=true;revealCalendar();renderPresence();validateCalendarAccess();refreshOpenWiki(calId);loadDateNotes().catch(error=>toast(error.message));loadMonthNotes().catch(error=>toast(error.message));}
   };
   stream.onerror=()=>{
    if(isPrimary){connected=false;renderPresence();validateCalendarAccess(true);}
   };
   stream.addEventListener('change',async()=>{
    try{
     await loadAllSelectedEvents();
     renderCalendar();
     refreshOpenEventView();
    }catch(e){if(e.status===403&&current?.id===calId)denyCalendarAccess(e.message);else toast(e.message);}
   });
   stream.addEventListener('members',()=>{
    assigneeRosters.delete(calId);
    if(current?.id===calId&&isAssigneeView())renderCalendar();
    const form=$('#event-form');
    if($('#event-dialog').open&&form.elements.calendar_id.value===calId){
     loadEventAssignees(calId,form.elements.assignee_id.value);
    }
   });
   stream.addEventListener('notes',()=>{
    if(current?.id===calId){loadDateNotes().catch(e=>toast(e.message));refreshOpenWiki(calId);}
   });
   stream.addEventListener('month-notes',()=>{
    if(current?.id===calId){loadMonthNotes().catch(e=>toast(e.message));refreshOpenWiki(calId);}
   });
   stream.addEventListener('wiki-posts',()=>refreshOpenWiki(calId));
   if(isPrimary){
    connection=stream;
    stream.addEventListener('access-revoked',()=>{if(deletingCalendarId===calId){stream.close();return;}if(current?.id===calId)denyCalendarAccess('이 캘린더의 참여 권한이 해제됐어요.');else stream.close();});
    stream.addEventListener('session-ended',e=>{let reason='';try{reason=JSON.parse(e.data).reason;}catch{}if(current?.id===calId)denyCalendarAccess(reason==='device-logout'?remoteLogoutMessage(locale):'관리자가 이 기기의 세션을 종료했어요. 다시 로그인해 주세요.');else stream.close();});
    stream.addEventListener('event-collab',()=>{
     if(typeof loadCalendarActivities==='function')loadCalendarActivities().catch(()=>{});
     if(editing&&$('#event-dialog')?.open&&typeof loadEventCollaboration==='function')loadEventCollaboration(editing.id).catch(()=>{});
    });
    stream.addEventListener('inbox',e=>boardInbox.handleIncomingInboxEvent(e.data));
    stream.addEventListener('tasks',()=>boardInbox.handleTasksStreamEvent());
    stream.addEventListener('profile',async()=>{
     try{const account=await api('/api/me');if(account.user?.id===me.user?.id){me.user=account.user;renderAccountName();reprojectLoadedEvents();renderCalendar();}}catch(error){toast(error.message);}
    });
    stream.addEventListener('calendar',()=>refreshCalendarMetadata().catch(e=>toast(e.message)));
    stream.addEventListener('members',()=>{if(isSettingsPanel('calendar')&&managedCalendar?.id===calId)loadCalendarDetails(false);});
    stream.addEventListener('presence',e=>{
     if(current?.id!==calId)return;
     sessions=JSON.parse(e.data);
     renderPresence();
     if(isSettingsPanel('calendar')&&managedCalendar?.id===calId)loadCalendarDetails(false);
    });
   }
  }catch(e){console.error(`스트림 생성 실패 (${calId}):`,e);}
 }
}

function openColorPicker(calId, anchorElem){
 activeColorPickerCalId=calId;
 const popover=$('#calendar-color-popover');
 const grid=$('#calendar-color-popover-grid');
 if(!popover||!grid)return;
 const cal=calendars.find(c=>c.id===calId);
 const currentColor=getCalendarColor(cal);
 grid.innerHTML=EVENT_COLORS.map(color=>`
  <button type="button" class="color-swatch-btn ${color} ${color===currentColor?'selected':''}" data-choose-color="${color}" aria-label="${calendarColorNames[color]}" title="${calendarColorNames[color]}">${color===currentColor?'✓':''}</button>
 `).join('');
 popover.hidden=false;

 grid.querySelectorAll('[data-choose-color]').forEach(btn=>{
  btn.onclick=e=>{
   e.stopPropagation();
   const chosen=btn.dataset.chooseColor;
   const targetCalId=activeColorPickerCalId;
   closeColorPicker();
   if(targetCalId)setCalendarColor(targetCalId, chosen);
  };
 });

 if(anchorElem && typeof anchorElem.getBoundingClientRect === 'function'){
  const rect=anchorElem.getBoundingClientRect();
  const popW=popover.offsetWidth||190;
  const popH=popover.offsetHeight||76;
  let left=rect.right+8;
  if(left+popW>window.innerWidth-10){
   left=Math.max(10,rect.left-popW-8);
  }
  let top=rect.top - 6;
  if(top+popH>window.innerHeight-10){
   top=Math.max(10,window.innerHeight-popH-10);
  }
  if(top<10)top=10;
  popover.style.left=`${Math.round(left)}px`;
  popover.style.top=`${Math.round(top)}px`;
 }
}

function closeColorPicker(){
 const popover=$('#calendar-color-popover');
 if(popover)popover.hidden=true;
 activeColorPickerCalId=null;
}

document.addEventListener('click', e=>{
 const popover=$('#calendar-color-popover');
 if(popover&&!popover.hidden&&!e.target.closest('#calendar-color-popover')&&!e.target.closest('[data-color-cal-id]')){
  closeColorPicker();
 }
});

async function setCalendarColor(calId, color){
 userCalendarColors[calId]=color;
 try{localStorage.setItem('moa_calendar_colors',JSON.stringify(userCalendarColors));}catch{}
 const cal=calendars.find(c=>c.id===calId);
 if(cal)cal.color=color;
 if(current?.id===calId)current.color=color;
 events.forEach(ev=>{
  if(ev.calendar_id===calId){
   ev.calendar_color=color;
  }
 });
 renderCalendarListUI();
 renderCalendar();
 if(cal&&cal.role==='owner'){
  api(`/api/calendars/${calId}/settings`,'PUT',{name:cal.name,color}).catch(console.error);
 }
}

function renderMobileMenuCalendars(){
 const el=$('#mobile-menu-calendars');
 if(!el)return;
 el.innerHTML=calendars.length?renderCalendarListItems(true):'<p class="muted small">새 캘린더를 만들어 시작하세요.</p>';
 attachCalendarInteractions();
}

function renderCalendarManagementLists(connections=[]){
 const calendarList=$('#calendar-management-list');
 if(calendarList)calendarList.innerHTML=calendars.length?calendars.map((cal,index)=>`<div class="calendar-management-row"><span class="dot calendar-color-dot ${esc(getCalendarColor(cal))}" aria-hidden="true"></span><span class="calendar-management-name">${esc(cal.name)}${cal.id===defaultCalendar()?.id?`<small>기본 캘린더</small>`:''}</span><span class="calendar-order-actions"><button type="button" data-calendar-order="${cal.id}" data-order-step="-1" aria-label="${esc(cal.name)} 위로 이동" ${index===0?'disabled':''}>↑</button><button type="button" data-calendar-order="${cal.id}" data-order-step="1" aria-label="${esc(cal.name)} 아래로 이동" ${index===calendars.length-1?'disabled':''}>↓</button></span><small>${{owner:'관리자',editor:'편집',viewer:'보기'}[cal.role]||''}</small><button type="button" class="secondary" data-management-calendar="${esc(cal.slug||cal.id)}">관리</button></div>`).join(''):'<p class="muted small">아직 참여한 캘린더가 없어요.</p>';
 const externalList=$('#external-calendar-management-list');
 const external=(connections||[]).flatMap(conn=>(conn.calendars||[]).map(cal=>({...cal,provider:conn.provider,accountEmail:conn.accountEmail,connectionStatus:conn.connectionStatus})));
 if(externalList)externalList.innerHTML=external.length?external.map(cal=>`<div class="calendar-management-row external-calendar-management-row"><span class="apple-badge-icon" aria-hidden="true">${cal.provider==='icloud'?'':'↗'}</span><span class="calendar-management-name">${esc(cal.displayName)}<small>${esc(cal.accountEmail||'')}</small></span><small>${cal.provider==='icloud'?'iCloud':'Google'}</small><button type="button" class="text-button danger" data-unlink-external-calendar="${esc(cal.id)}" data-external-calendar-name="${esc(cal.displayName)}">연결 해제</button></div>`).join(''):'<p class="muted small">연결된 외부 캘린더가 없어요.</p>';
}

function openCalendarManagement(){openSettingsPage('calendars');}
async function loadSettingsCalendars(){
 $('#calendar-management-error').textContent='';
 renderCalendarManagementLists();
 try{
  const result=await api('/api/me/calendar-connections');
  renderCalendarManagementLists(result.connections||[]);
 }catch(error){$('#calendar-management-error').textContent=error.message;}
}

function dayEvents(key){return events.filter(e=>e.start.slice(0,10)<=key&&e.end>`${key}T00:00`).sort(compareEventsBySortOrder);}
function shiftDate(key,days){const d=new Date(`${key}T12:00:00`);d.setDate(d.getDate()+days);return dateKey(d);}

function getEventRange(e){
 const startKey=(e.start||'').slice(0,10);
 const endStr=e.end||e.start||'';
 const endKey=/^00:00(?::00(?:\.000)?)?$/.test(endStr.slice(11))?shiftDate(endStr.slice(0,10),-1):endStr.slice(0,10);
 const safeEndKey=endKey<startKey?startKey:endKey;
 return {startKey,endKey:safeEndKey,multiDay:safeEndKey>startKey};
}

// Multi-day bars go below that week's single-day events, but stay within the visible rows.
function allocateWeekSlots(weekKeys,eventList=events,visibleCount=Infinity){
 const weekStartKey=weekKeys[0];
 const weekEndKey=weekKeys[6];

 const overlapping=eventList.filter(e=>{
  const {startKey,endKey}=getEventRange(e);
  return startKey<=weekEndKey&&endKey>=weekStartKey;
 });

 const eventMetas=overlapping.map(e=>{
  const {startKey,endKey,multiDay}=getEventRange(e);
  const sIdx=weekKeys.indexOf(startKey);
  const startCol=sIdx===-1?0:sIdx;
  const eIdx=weekKeys.indexOf(endKey);
  const endCol=eIdx===-1?6:eIdx;
  return {
   event:e,
   startKey,
   endKey,
   multiDay,
   startCol,
   endCol,
   spanInWeek:endCol-startCol+1
  };
 });

 eventMetas.sort((a,b)=>{
  if(a.multiDay!==b.multiDay)return a.multiDay?-1:1;
  if(a.startCol!==b.startCol)return a.startCol-b.startCol;
  if(b.spanInWeek!==a.spanInWeek)return b.spanInWeek-a.spanInWeek;
  return compareEventsBySortOrder(a.event,b.event);
 });

 const colSlots=Array.from({length:7},()=>[]);

 const singlesPerDay=Array(7).fill(0),barsPerDay=Array(7).fill(0);
 for(const {multiDay,startCol,endCol} of eventMetas){
  for(let c=startCol;c<=endCol;c++)(multiDay?barsPerDay:singlesPerDay)[c]++;
 }

 // eventMetas lists multi-day events first, so single-day events fill the rows left above the bars.
 for(const {event,multiDay,startCol,endCol} of eventMetas){
  let slot=0;
  if(multiDay){
   const below=Math.max(...singlesPerDay.slice(startCol,endCol+1));
   const lastVisible=Math.max(0,visibleCount-Math.max(...barsPerDay.slice(startCol,endCol+1)));
   slot=Math.min(below,lastVisible);
  }
  while(colSlots.slice(startCol,endCol+1).some(slots=>slots[slot]))slot++;

  for(let c=startCol;c<=endCol;c++){
   while(colSlots[c].length<slot)colSlots[c].push(null);
   colSlots[c][slot]=event;
  }
 }

 return colSlots;
}

const dateLabel=d=>d.toLocaleDateString(locale,{month:'long',day:'numeric',weekday:'short'});
const dayNames=Array.from({length:7},(_,i)=>new Date(2026,9,11+i).toLocaleDateString(locale,{weekday:'short'}));
function formatPeriodTitle(){
 const options={year:'numeric',month:'long'};
 if(viewMode==='month')return month.toLocaleDateString(locale,options);
 const d=new Date(`${selected}T12:00:00`);
 if(viewMode==='day')return d.toLocaleDateString(locale,{...options,day:'numeric',weekday:'short'});
 const start=new Date(d);start.setDate(d.getDate()-d.getDay());
 const end=new Date(start);end.setDate(start.getDate()+6);
 return new Intl.DateTimeFormat(locale,{...options,day:'numeric'}).formatRange(start,end);
}

function syncWithAndroidWidget(){
 if(window.MoaAndroidBridge){
  try{
   if(typeof window.MoaAndroidBridge.syncEventsData==='function'){
    window.MoaAndroidBridge.syncEventsData(
     JSON.stringify(events||[]),
     JSON.stringify(calendars||[])
    );
   }else if(typeof window.MoaAndroidBridge.syncWidget==='function'){
    window.MoaAndroidBridge.syncWidget();
   }
  }catch(e){
   console.warn('Android sync error:',e);
  }
 }
 if(window.MoaMacBridge){
  try{
   if(typeof window.MoaMacBridge.syncEventsData==='function'){
    window.MoaMacBridge.syncEventsData(
     JSON.stringify(events||[]),
     JSON.stringify(calendars||[])
    );
   }
  }catch(e){
   console.warn('macOS notification sync error:',e);
  }
 }
}

async function openTaskLink(calendarId,taskId){
 const target=calendars.find(c=>c.id===calendarId||c.slug===calendarId);
 if(!target){toast(tr('접근할 수 없는 캘린더예요.'));return;}
 if(current?.id!==target.id)await selectCalendar(target.id,false);
 await boardInbox.openTaskFromLink(taskId);
}
function handleTaskLinkParams(){
 const params=new URLSearchParams(location.search);
 const calendarId=params.get('calendar'),taskId=params.get('task');
 if(!calendarId||!taskId||!calendars.length)return;
 const clean=new URL(location.href);
 clean.searchParams.delete('calendar');clean.searchParams.delete('task');
 history.replaceState({},'',clean.pathname+(clean.search||'')+clean.hash);
 openTaskLink(calendarId,taskId).catch(e=>toast(e.message));
}
function handleWidgetUrlParams(){
 const params=new URLSearchParams(location.search);
 const action=params.get('action');
 const date=params.get('date');
 const eventId=params.get('event_id');
 if(action||date||eventId){
  window.handleMoaWidgetAction(action,date,eventId);
  const cleanUrl=new URL(location.href);
  cleanUrl.searchParams.delete('action');
  cleanUrl.searchParams.delete('date');
  cleanUrl.searchParams.delete('event_id');
  history.replaceState({},'',cleanUrl.pathname+(cleanUrl.search?cleanUrl.search:'')+cleanUrl.hash);
 }
}

window.handleMoaWidgetAction=function(action,date,eventId){
 if(date&&/^\d{4}-\d{2}-\d{2}$/.test(date)){
  selected=date;
  currentDate=new Date(`${date}T00:00:00`);
  renderCalendar();
 }
 if(action==='new_event'||action==='new-event'){
  const targetDate=date||selected||todayKey();
  setTimeout(()=>{
   openEvent(null,`${targetDate}T09:00`,`${targetDate}T10:00`);
  },80);
 }else if(eventId){
  const found=(events||[]).find(e=>e.id===eventId);
  if(found){
   setTimeout(()=>{
    openEvent(found);
   },80);
  }
 }
};

let browserReminderTimers=[];
document.addEventListener('visibilitychange',()=>{if(!document.hidden)scheduleBrowserReminders();});
setInterval(scheduleBrowserReminders, 60 * 60 * 1000);
function scheduleBrowserReminders(){
 syncWithAndroidWidget();
 browserReminderTimers.forEach(timer=>clearTimeout(timer)); browserReminderTimers=[];
 if(!('Notification' in window)||Notification.permission!=='granted')return;
 const now=Date.now();
 const tz=getEffectiveTimeZone();
 for(const ev of events){if(!ev.reminder_enabled||ev.is_cancelled)continue;
  const start=ev.start_at?Date.parse(ev.start_at):zonedLocalToUtc(String(ev.start).slice(0,16),tz).getTime(), due=start-Number(ev.reminder_minutes||10)*60000, delay=due-now;
  if(delay<0||delay>2147480000)continue;
  browserReminderTimers.push(setTimeout(()=>{
   if(Notification.permission==='granted'){
    const n=new Notification(ev.title,{body:'일정이 곧 시작돼요.',tag:`event-${ev.id}`,icon:'/icons/icon-192.png'});
    n.onclick=()=>{window.focus();};
   }
  },delay));
 }
}

function urlBase64ToUint8Array(base64String) {
 const padding = '='.repeat((4 - base64String.length % 4) % 4);
 const base64 = (base64String + padding).replace(/\-/g, '+').replace(/_/g, '/');
 const rawData = window.atob(base64);
 const outputArray = new Uint8Array(rawData.length);
 for (let i = 0; i < rawData.length; ++i) {
  outputArray[i] = rawData.charCodeAt(i);
 }
 return outputArray;
}

let swRegistration = null;
async function registerServiceWorker() {
 if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
 try {
  swRegistration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  return swRegistration;
 } catch (err) {
  console.warn('Service Worker registration failed:', err);
  return null;
 }
}

async function getPushSubscription() {
 if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
 try {
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
 } catch {
  return null;
 }
}

async function subscribeToPush() {
 if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
  throw new Error('이 브라우저는 웹 푸시 알림을 지원하지 않습니다.');
 }
 const perm = await Notification.requestPermission();
 if (perm !== 'granted') {
  throw new Error('브라우저 알림 권한이 허용되지 않았습니다.');
 }
 const reg = await navigator.serviceWorker.ready;
 let sub = await reg.pushManager.getSubscription();
 if (!sub) {
  const res = await api('/api/push/vapid-public-key');
  if (!res?.publicKey) throw new Error('푸시 공개 키를 가져오지 못했습니다.');
  sub = await reg.pushManager.subscribe({
   userVisibleOnly: true,
   applicationServerKey: urlBase64ToUint8Array(res.publicKey)
  });
 }
 await api('/api/push/subscribe', 'POST', { subscription: sub });
 return sub;
}

// Keep this browser's push subscription tied to the current login, and drop it when the server no longer has it
// (e.g. this device was signed out from another device) so the notification switch shows the real state.
async function linkPushToLogin() {
 try {
  const sub = await getPushSubscription();
  if (!sub) return;
  const { registered } = await api('/api/push/link', 'POST', { endpoint: sub.endpoint });
  if (!registered) await sub.unsubscribe();
 } catch (e) { console.warn('Push link failed:', e.message); }
}

async function unsubscribeFromPush() {
 const sub = await getPushSubscription();
 if (sub) {
  await api('/api/push/unsubscribe', 'POST', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
 }
}

async function updatePushSettingsUI() {
 const card = $('#push-settings-card');
 if (!card) return;
 const toggle = $('#push-notification-toggle');
 const statusText = $('#push-status-text');
 const testAction = $('#push-test-action');
 const iosHint = $('#push-ios-hint');

 const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
 const isStandalone = window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;

 if (isIOS && !isStandalone && iosHint) {
  iosHint.hidden = false;
 }

 if (window.MoaAndroidBridge) {
  if (toggle) { toggle.checked = true; toggle.disabled = true; }
  if (statusText) statusText.textContent = tr('안드로이드 앱 전용 알림 매니저로 보호받고 있어요.');
  if (testAction) testAction.hidden = true;
  return;
 }

 if (window.MoaMacBridge) {
  if (toggle) { toggle.checked = true; toggle.disabled = true; }
  if (statusText) statusText.textContent = tr('macOS 전용 알림 매니저로 보호받고 있어요.');
  if (testAction) testAction.hidden = false;
  return;
 }

 if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
  if (toggle) { toggle.checked = false; toggle.disabled = true; }
  if (statusText) statusText.textContent = '이 환경은 웹 푸시를 지원하지 않아요.';
  if (testAction) testAction.hidden = true;
  return;
 }

 if (Notification.permission === 'denied') {
  if (toggle) { toggle.checked = false; toggle.disabled = false; }
  if (statusText) statusText.textContent = '브라우저 설정에서 알림이 차단되어 있어요.';
  if (testAction) testAction.hidden = true;
  return;
 }

 const sub = await getPushSubscription();
 if (sub) {
  if (toggle) { toggle.checked = true; toggle.disabled = false; }
  if (statusText) statusText.textContent = '백그라운드 푸시 알림이 활성화되어 있어요.';
  if (testAction) testAction.hidden = false;
 } else {
  if (toggle) { toggle.checked = false; toggle.disabled = false; }
  if (statusText) statusText.textContent = '스위치를 켜서 브라우저가 꺼져도 알림을 받아보세요.';
  if (testAction) testAction.hidden = true;
 }
}

function initializePushSettings() {
 const toggle = $('#push-notification-toggle');
 if (toggle) {
  toggle.onchange = async () => {
   const want = toggle.checked;
   toggle.disabled = true;
   try {
    if (want) {
     await subscribeToPush();
     toast('웹 푸시 알림을 켰어요.');
    } else {
     await unsubscribeFromPush();
     toast('웹 푸시 알림을 껐어요.');
    }
   } catch (e) {
    toast(e.message);
   } finally {
    toggle.disabled = false;
    await updatePushSettingsUI();
   }
  };
 }

 const testBtn = $('#push-test-btn');
 if (testBtn) {
  testBtn.onclick = async () => {
   testBtn.disabled = true;
   const resSpan = $('#push-test-result');
   if (resSpan) resSpan.textContent = tr('전송 중…');
   if (window.MoaMacBridge && typeof window.MoaMacBridge.testNotification === 'function') {
    window.MoaMacBridge.testNotification();
    if (resSpan) resSpan.textContent = tr('테스트 알림을 보냈어요!');
    toast(tr('테스트 푸시 알림을 발송했어요.'));
    testBtn.disabled = false;
    return;
   }
   try {
    const res = await api('/api/push/test', 'POST', {});
    if (resSpan) resSpan.textContent = res.sentCount > 0 ? '테스트 알림을 보냈어요!' : '구독 정보를 찾지 못했어요.';
    toast('테스트 푸시 알림을 발송했어요.');
   } catch (e) {
    if (resSpan) resSpan.textContent = '전송 실패';
    toast(e.message);
   } finally {
    testBtn.disabled = false;
   }
  };
 }
}

function setMobileSearchOpen(open){
 $('#calendar-search').classList.toggle('is-open',open);
 $('#mobile-search-trigger').setAttribute('aria-expanded',String(open));
 const input=$('#event-search');
 if(open)input.focus({preventScroll:true});
 else{input.blur();input.value='';renderEventSearch();}
}

function searchAssigneeName(e){
 if(!e.assignee_id||sandboxMode)return '';
 const roster=getAssigneeRoster(e.calendar_id||current?.id);
 if(!roster.members&&!roster.failed)roster.promise.then(()=>{if($('#event-search')?.value.trim())scheduleSearchRefresh();});
 return roster.members?.find(member=>member.id===e.assignee_id)?.name||'';
}
let searchRefreshTimer=0;
function scheduleSearchRefresh(){
 clearTimeout(searchRefreshTimer);
 searchRefreshTimer=setTimeout(renderEventSearch,0);
}

// Say where the match is when the title does not show it.
function eventSearchHint(e,query){
 const has=value=>String(value||'').toLocaleLowerCase(locale).includes(query.toLocaleLowerCase(locale));
 if(has(e.title)||has(e.category))return '';
 if(has(e.location))return `${tr('장소')} · ${e.location}`;
 const assignee=searchAssigneeName(e);
 if(has(assignee))return `${tr('담당자')} · ${assignee}`;
 return has(e.notes)?tr('메모'):'';
}

function renderEventSearch(){
 const input=$('#event-search'), box=$('#event-search-results'); if(!input||!box)return;
 const query=input.value.trim();
 if(!query){box.hidden=true;box.innerHTML='';return;}
 const matches=searchEvents([...events,...monthlyItems],query,{locale,assigneeName:searchAssigneeName});
 box.innerHTML=matches.length?matches.map(e=>e.month?`<button type="button" class="event-search-result" data-search-monthly="${esc(e.id)}"><strong>${esc(e.title)}</strong><span>${e.is_todo?'To Do':'월간 일정'} · ${esc(e.month)}</span></button>`:`<button type="button" class="event-search-result" data-search-event="${esc(e.id)}"><strong>${esc(e.title)}</strong><span>${esc(eventSearchHint(e,query)||e.category||'카테고리 없음')} · ${esc(e.start.slice(0,10))}</span></button>`).join(''):'<p class="event-search-empty">검색 결과가 없어요.</p>';
 box.hidden=false;
}

function visibleMonth(){return viewMode==='month'?dateKey(month).slice(0,7):selected.slice(0,7);}

function renderMonthlyItems(){
 const section=$('#monthly-items');if(!section)return;
 section.hidden=!current;if(!current)return;
 const items=monthlyItems.filter(item=>item.month===visibleMonth()&&selectedCalendarIds.has(item.calendar_id)).sort((a,b)=>Number(a.completed)-Number(b.completed));
 const count=items.length;
 const badgeHtml=count>0?`<span class="monthly-badge">${count}</span>`:'';
 section.classList.toggle('collapsed',monthlyCollapsed);
 section.innerHTML=`<div class="monthly-items-header">
  <button type="button" class="monthly-toggle-btn" id="monthly-toggle-btn" aria-expanded="${!monthlyCollapsed}" aria-label="${monthlyCollapsed?'이달의 일정 펼치기':'이달의 일정 접기'}">
   <span class="monthly-toggle-icon" aria-hidden="true">${monthlyCollapsed?'▸':'▾'}</span>
   <h3 id="monthly-items-heading">이달의 일정</h3>
   ${badgeHtml}
  </button>
  <button type="button" id="add-monthly-item" class="monthly-add" ${!defaultCalendar()?'disabled':''} title="월간 항목 추가"><span aria-hidden="true">＋</span> 추가</button>
 </div>
 <div class="monthly-items-body" id="monthly-items-body" ${monthlyCollapsed?'hidden':''}>
  <p class="monthly-items-hint">날짜 없이 이달의 일정과 To Do를 모아보세요.</p>
  ${monthlyLoadError?'<p class="monthly-load-error" role="status">월간 항목을 불러오지 못했어요. <button type="button" id="retry-monthly-items">다시 시도</button></p>':''}
  <div class="monthly-items-list">${count?items.map(item=>{
   const cal=calendars.find(c=>c.id===item.calendar_id),readonly=calendarIsReadOnly(cal);
   return `<div class="monthly-item ${item.completed?'completed':''}">
    ${item.is_todo?`<label class="monthly-check"><input type="checkbox" data-monthly-check="${esc(item.id)}" aria-label="${esc(item.title)} — ${item.completed?'완료됨':'미완료'}" ${item.completed?'checked':''} ${readonly||monthlyChecking.has(item.id)?'disabled':''}></label>`:`<span class="monthly-event-marker" aria-hidden="true">•</span>`}
    <button type="button" class="monthly-item-detail" data-monthly-item="${esc(item.id)}"><span class="monthly-item-title">${esc(item.title)}</span><span class="monthly-item-calendar"><span class="dot calendar-color-dot ${esc(getCalendarColor(cal))}" aria-hidden="true"></span>${esc(cal?.name||'')}</span></button>
   </div>`;
  }).join(''):`<p class="monthly-items-empty">${monthlyLoading?'불러오는 중…':monthlyLoadError?'':selectedCalendarIds.size?'아직 등록된 월간 항목이 없어요.':'표시할 캘린더를 선택해 주세요.'}</p>`}</div>
 </div>`;
 $('#monthly-toggle-btn').onclick=()=>{
  monthlyCollapsed=!monthlyCollapsed;
  renderMonthlyItems();
 };
 $('#add-monthly-item').onclick=()=>openMonthlyItem();
 if($('#retry-monthly-items'))$('#retry-monthly-items').onclick=async()=>{await loadAllSelectedEvents();renderCalendar();};
 section.querySelectorAll('[data-monthly-item]').forEach(button=>button.onclick=()=>openMonthlyItem(monthlyItems.find(item=>item.id===button.dataset.monthlyItem)));
 section.querySelectorAll('[data-monthly-check]').forEach(input=>input.onchange=()=>toggleMonthlyItem(input));
}

// Income and expenses written on this month's events. Hidden until at least one event has an amount.
let moneyFilter='',moneyCollapsed=false;
function renderMoneySummary(){
 const section=$('#money-summary');if(!section)return;
 const summary=monthlyMoney(events,visibleMonth());
 section.hidden=!current||!summary.count;
 if(section.hidden){section.replaceChildren();return;}
 section.innerHTML=renderMonthlyMoney({summary,filter:moneyFilter,collapsed:moneyCollapsed,locale,esc,dayLabel:e=>dateLabel(new Date(`${e.start.slice(0,10)}T12:00:00`))});
 section.querySelector('[data-money-toggle]').onclick=()=>{moneyCollapsed=!moneyCollapsed;renderMoneySummary();$('#money-summary [data-money-toggle]').focus();};
 section.querySelectorAll('[data-money-filter]').forEach(button=>button.onclick=()=>{
  const name=button.dataset.moneyFilter;
  moneyFilter=moneyFilter===name?'':name;renderMoneySummary();$(`#money-summary [data-money-filter=${name}]`).focus();
 });
 section.querySelectorAll('[data-money-event]').forEach(button=>button.onclick=()=>openEvent(events.find(e=>e.id===button.dataset.moneyEvent)));
}

async function toggleMonthlyItem(input){
 const item=monthlyItems.find(item=>item.id===input.dataset.monthlyCheck);
 if(!item||monthlyChecking.has(item.id))return;
 monthlyChecking.add(item.id);input.disabled=true;
 try{
  const saved=await api(`/api/calendars/${item.calendar_id}/monthly-items/${item.id}`,'PATCH',{version:item.version,completed:input.checked});
  const index=monthlyItems.findIndex(row=>row.id===item.id);
  if(index!==-1&&monthlyItems[index].version<=saved.version)monthlyItems[index]=saved;
 }catch(error){toast(error.message);await loadAllSelectedEvents();}
 finally{monthlyChecking.delete(item.id);renderMonthlyItems();}
}

function setMonthlyItemMode(editable){
 const form=$('#monthly-item-form'),canEdit=!calendarIsReadOnly(editingMonthlyItem?calendars.find(cal=>cal.id===editingMonthlyItem.calendar_id):defaultCalendar());
 const editing=editable&&canEdit;
 for(const field of form.querySelectorAll('input,textarea,select'))field.disabled=!editing;
 form.elements.calendar_id.disabled=!editing||Boolean(editingMonthlyItem);
 $('#monthly-item-heading').textContent=editing?(editingMonthlyItem?'월간 항목 수정':'월간 항목 추가'):'월간 항목 보기';
 $('#edit-monthly-item').hidden=editing||!canEdit;
 $('#delete-monthly-item').hidden=!editing||!editingMonthlyItem;
 $('#save-monthly-item').hidden=!editing;
}

function openMonthlyItem(item=null){
 if(monthlySaving)return;
 const form=$('#monthly-item-form');form.reset();
 editingMonthlyItem=item?{...item}:null;
 form.elements.title.value=item?.title||'';
 form.elements.month.value=item?.month||visibleMonth();
 form.elements.notes.value=item?.notes||'';
 form.elements.item_type.value=item?.is_todo?'todo':'event';
 const choices=item?calendars.filter(cal=>cal.id===item.calendar_id):calendars.filter(cal=>!calendarIsReadOnly(cal));
 form.elements.calendar_id.innerHTML=choices.map(cal=>`<option value="${esc(cal.id)}">${esc(cal.name)}</option>`).join('');
 form.querySelector('.form-error').textContent='';
 setMonthlyItemMode(!item);
 $('#monthly-item-dialog').showModal();
 if(!item)form.elements.title.focus({preventScroll:true});
}

$('#edit-monthly-item').onclick=()=>{setMonthlyItemMode(true);$('#monthly-item-form').elements.title.focus();};
$('#monthly-item-form').onsubmit=async event=>{
 event.preventDefault();if(monthlySaving)return;
 const form=event.currentTarget,calendarId=editingMonthlyItem?.calendar_id||form.elements.calendar_id.value;
 if(!calendarId)return;
 const data={title:form.elements.title.value,month:form.elements.month.value,notes:form.elements.notes.value,is_todo:form.elements.item_type.value==='todo',...(editingMonthlyItem?{version:editingMonthlyItem.version}:{})};
 monthlySaving=true;$('#save-monthly-item').disabled=true;$('#delete-monthly-item').disabled=true;
 form.querySelector('.form-error').textContent='';
 try{
  await api(`/api/calendars/${calendarId}/monthly-items${editingMonthlyItem?`/${editingMonthlyItem.id}`:''}`,editingMonthlyItem?'PUT':'POST',data);
  $('#monthly-item-dialog').close();
  selectedCalendarIds.add(calendarId);saveSelectedCalendars();
  month=new Date(`${data.month}-01T12:00:00`);
  if(selected.slice(0,7)!==data.month)selected=`${data.month}-01`;
  renderCalendarListUI();syncCalendarStreams();
  await loadAllSelectedEvents();renderCalendar();toast('월간 항목을 저장했어요.');
 }catch(error){form.querySelector('.form-error').textContent=error.message;}
 finally{monthlySaving=false;$('#save-monthly-item').disabled=false;$('#delete-monthly-item').disabled=false;}
};
$('#delete-monthly-item').onclick=async()=>{
 if(!editingMonthlyItem||monthlySaving||!confirm(tr('이 월간 항목을 삭제할까요?')))return;
 const item={...editingMonthlyItem};monthlySaving=true;$('#delete-monthly-item').disabled=true;$('#save-monthly-item').disabled=true;
 try{
  await api(`/api/calendars/${item.calendar_id}/monthly-items/${item.id}`,'DELETE',{version:item.version});
  $('#monthly-item-dialog').close();await loadAllSelectedEvents();renderCalendar();toast('월간 항목을 삭제했어요.');
 }catch(error){$('#monthly-item-form .form-error').textContent=error.message;}
 finally{monthlySaving=false;$('#delete-monthly-item').disabled=false;$('#save-monthly-item').disabled=false;}
};

let dragDdayId=null;
function getSavedDdayOrder(){
 try{
  const parsed=JSON.parse(localStorage.getItem('moa_dday_order'));
  return Array.isArray(parsed)?parsed:[];
 }catch{
  return [];
 }
}
function saveDdayOrder(ids){
 try{localStorage.setItem('moa_dday_order',JSON.stringify(ids));}catch{}
}
function renderDdayWidgets(){
 const bar=$('#dday-widget-bar');
 if(!bar)return;
 const ddayEvents=events.filter(e=>Boolean(e.is_dday));
 if(!current||!ddayEvents.length){
  bar.hidden=true;
  bar.innerHTML='';
  return;
 }
 const today=todayKey();
 const sorted=sortDdayEvents(ddayEvents,getSavedDdayOrder());
 const canReorder=sorted.length>1;
 bar.hidden=false;
 bar.innerHTML=sorted.map((ev,idx)=>{
  const label=formatDdayLabel(ev.start,today);
  const diff=calculateDdayDiff(ev.start,today);
  const stateClass=diff===0?'is-dday-today':diff<0?'is-dday-past':'is-dday-upcoming';
  const color=esc(ev.color||'sage');
  const dateStr=esc(ev.start.slice(0,10));
  const cancelledClass=ev.is_cancelled?'is-cancelled':'';
  return `<div class="dday-widget ${color} ${stateClass} ${cancelledClass}" draggable="${canReorder}" data-dday-widget="${esc(ev.id)}">
   ${canReorder?`<button type="button" class="dday-move-btn" data-dday-move="${esc(ev.id)}" data-dday-step="-1" aria-label="${esc(ev.title)} 앞으로 이동" title="${locale==='en'?'Move left':'앞으로 이동'}" ${idx===0?'disabled':''}>‹</button>`:''}
   <button type="button" class="dday-widget-main" data-dday-open="${esc(ev.id)}" title="${esc(ev.title)} (${dateStr})">
    <span class="dday-badge">${esc(label)}</span>
    <span class="dday-title">${esc(ev.title)}</span>
   </button>
   ${canReorder?`<button type="button" class="dday-move-btn" data-dday-move="${esc(ev.id)}" data-dday-step="1" aria-label="${esc(ev.title)} 뒤로 이동" title="${locale==='en'?'Move right':'뒤로 이동'}" ${idx===sorted.length-1?'disabled':''}>›</button>`:''}
  </div>`;
 }).join('');
 bar.querySelectorAll('[data-dday-move]').forEach(btn=>{
  btn.onclick=e=>{
   e.stopPropagation();
   const nextOrder=moveDdayOrder(ddayEvents,getSavedDdayOrder(),btn.dataset.ddayMove,Number(btn.dataset.ddayStep));
   saveDdayOrder(nextOrder);
   renderDdayWidgets();
  };
 });
 bar.querySelectorAll('[data-dday-open]').forEach(btn=>{
  btn.onclick=e=>{
   e.stopPropagation();
   const ev=events.find(item=>item.id===btn.dataset.ddayOpen);
   if(!ev)return;
   selected=ev.start.slice(0,10);
   month=new Date(`${selected}T12:00:00`);
   renderCalendar();
   openEvent(ev);
  };
 });
 if(canReorder){
  bar.querySelectorAll('[data-dday-widget]').forEach(card=>{
   card.ondragstart=e=>{
    dragDdayId=card.dataset.ddayWidget;
    card.classList.add('is-dragging');
    if(e.dataTransfer){
     e.dataTransfer.effectAllowed='move';
     try{e.dataTransfer.setData('text/plain',dragDdayId);}catch{}
    }
   };
   card.ondragend=()=>{
    dragDdayId=null;
    bar.querySelectorAll('.dday-widget').forEach(el=>el.classList.remove('is-dragging','drag-over'));
   };
   card.ondragover=e=>{
    if(!dragDdayId||dragDdayId===card.dataset.ddayWidget)return;
    e.preventDefault();
    if(e.dataTransfer)e.dataTransfer.dropEffect='move';
    card.classList.add('drag-over');
   };
   card.ondragleave=()=>{
    card.classList.remove('drag-over');
   };
   card.ondrop=e=>{
    e.preventDefault();
    card.classList.remove('drag-over');
    if(!dragDdayId||dragDdayId===card.dataset.ddayWidget)return;
    const nextOrder=moveDdayOrder(ddayEvents,getSavedDdayOrder(),dragDdayId,card.dataset.ddayWidget);
    dragDdayId=null;
    saveDdayOrder(nextOrder);
    renderDdayWidgets();
   };
  });
 }
}

function renderCalendar(){
 if(!$('#calendar'))return;
 const curMonthKey=visibleMonth();
 $('#month-title').innerHTML=`${esc(formatPeriodTitle())}${monthNoteMarker(curMonthKey)}`;
 $('#month-title').onclick=()=>openWikiPage(curMonthKey);
 $('#workspace-root').dataset.currentView=viewMode;
 $('#workspace-root').dataset.hasCalendar=String(Boolean(current));
 const laneActions=$('#assignee-view-actions');
 laneActions.hidden=!current||sandboxMode||viewMode==='month';
 $('#toggle-assignee-lanes').setAttribute('aria-pressed',String(isAssigneeView()));
 const freeSlots=$('#toggle-free-slots');
 if(freeSlots)freeSlots.hidden=isAssigneeView();
  renderMonthlyItems();
 renderMoneySummary();
 renderDdayWidgets();

 if(!current){
  $('#calendar').innerHTML=`<div class="empty-calendar">${emptyIcon}<h2>함께할 시간을 모아볼까요?</h2><p>첫 캘린더를 만들고 소중한 사람을 초대하세요.</p><button class="primary" id="first-calendar">첫 캘린더 만들기</button></div>`;
  $('#first-calendar').onclick=()=>$('#create-dialog').showModal();
 } else {
  if(isAssigneeView()) renderAssigneeView();
  else if(viewMode==='month') renderMonthView();
  else if(viewMode==='week') renderWeekView();
  else renderDayView();

  attachEventInteractions();
 }

 renderSelectedDate();
 renderPresence();
 renderMobileMenu();
 renderCalendarTzBadge();
}

// Time shown beside a title in the selected-date list; multi-day events show what applies to that date.
function agendaTimeLabel(e,key){
 if(e.all_day)return e.is_todo?'':'하루 종일';
 const {startKey,endKey,multiDay}=getEventRange(e);
 if(multiDay&&key>startKey)return key===endKey&&e.end.slice(0,10)===key?`~ ${formatKoreanTime(e.end)}`:'하루 종일';
 return formatKoreanTime(e.start);
}
function renderAgendaItem(e,key=e.start.slice(0,10)){
 const eventColor=esc(e.color||'sage');
 const time=agendaTimeLabel(e,key);
 return `<button class="agenda-item ${eventColor} ${e.is_todo?'is-todo has-todo':''} ${e.completed?'is-completed':''} ${e.is_cancelled?'is-cancelled':''}" data-agenda="${esc(e.id)}"><div class="todo-detail-line">${renderTodoCheck(e,'agenda-todo-check')}<strong>${esc(e.title)}</strong>${time?`<small class="agenda-item-time">${esc(time)}</small>`:''}</div></button>`;
}

function renderSelectedDate(){
 const d=new Date(`${selected}T12:00:00`);
 const holiday=getHoliday(selected);
 const holidayBadge=holiday?` <span class="agenda-holiday-badge">${esc(holiday)}</span>`:'';
 $('#agenda-date').innerHTML=`${esc(dateLabel(d))}${holidayBadge}${renderWeatherBadge(selected,'agenda')}${renderLunarLabel(selected,'agenda')}`;
 const items=dayEvents(selected);
 $('#agenda-count').textContent=`${items.length}개의 일정이 있어요`;
 $('#mobile-agenda-summary').textContent=`${dateLabel(d)}${holiday?` (${holiday})`:''} · ${items.length} ${locale==='en'?'events':'개 일정'}`;
 $('#agenda-list').innerHTML=items.length?items.map(e=>renderAgendaItem(e,selected)).join(''):`<div class="empty-agenda">${emptyIcon}<p>아직 일정이 없어요.<br>새로운 약속을 더해보세요.</p></div>`;
 document.querySelectorAll('[data-agenda]').forEach(b=>b.onclick=e=>{
  if(e.target.closest('[data-todo-check]'))return;
  openEvent(events.find(ev=>ev.id===b.dataset.agenda));
 });
 document.querySelectorAll('#agenda-list [data-todo-check]').forEach(cb=>{
  cb.onclick=e=>toggleEventCompleted(cb.dataset.todoCheck, e);
 });
 $('#new-event').disabled=!defaultCalendar();
 $('#mobile-create-event').hidden=!defaultCalendar();
 $('#agenda-add').disabled=!defaultCalendar();
 if(boardInbox.getWorkspaceMode()==='wiki')renderWiki();
}

function renderMobileMenu(){
 renderMobileMenuCalendars();
 document.querySelectorAll('[data-more-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.moreView===viewMode)));
 $('#mobile-more-dialog [data-mobile-action=share]').disabled=!current||current.role!=='owner';
 $('#mobile-more-dialog [data-mobile-action=sessions]').disabled=!current;
 $('#mobile-more-dialog [data-mobile-action=manage]').disabled=!current;
 renderMobileProfile();
}

function renderWeatherBadge(date,kind='month'){
 if(!isWeatherEnabled())return '';
 const entry=weatherForecast[date];
 if(!entry)return '';
 return renderWeatherBadgeHtml(entry,kind,locale);
}

function updateCalendarFooter(){
 const footer=$('.calendar-footer span');
 if(footer)footer.textContent=getCalendarFooterText();
}

async function loadWeatherForecast(loc=getSavedWeatherLocation()){
 weatherLocation=loc;
 updateCalendarFooter();
 updateWeatherSettingsUI();
 if(!isWeatherEnabled()){renderCalendar();return;}
 const reqId=++weatherRequest;
 try{
  const params=new URLSearchParams({lat:String(loc.latitude),lon:String(loc.longitude),timezone:loc.timezone||'Asia/Seoul'});
  let data;
  try{
   data=await api(`/api/weather?${params.toString()}`);
  }catch{
   const res=await fetch(buildOpenMeteoForecastUrl(loc));
   if(res.ok)data=await res.json();
  }
  if(reqId!==weatherRequest)return;
  weatherForecast=parseOpenMeteoDaily(data?.daily,data?.hourly);
  renderCalendar();
  updateWeatherSettingsUI();
 }catch(err){
  console.warn('Weather load error:',err);
 }
}

function updateWeatherSettingsUI(){
 const enabled=isWeatherEnabled();
 const loc=getSavedWeatherLocation();
 weatherLocation=loc;
 for(const toggle of [$('#weather-display-toggle'),$('#profile-weather-display-toggle')].filter(Boolean)){
  toggle.checked=enabled;
 }
 const controls=$('#weather-location-controls');
 if(controls)controls.hidden=!enabled;
 const select=$('#weather-location-select');
 if(select){
  const isPreset=WEATHER_PRESET_LOCATIONS.some(p=>p.id===loc.id);
  const options=WEATHER_PRESET_LOCATIONS.map(p=>`<option value="${esc(p.id)}" ${p.id===loc.id?'selected':''}>${esc(locale==='en'?p.nameEn:p.name)}${p.country&&p.country!=='대한민국'?` (${esc(p.country)})`:''}</option>`);
  if(!isPreset){
   options.unshift(`<option value="${esc(loc.id)}" selected>${esc(getWeatherLocationDisplayName(loc,locale))}</option>`);
  }
  select.innerHTML=options.join('');
 }
 const displayName=getWeatherLocationDisplayName(loc,locale);
 const status=$('#weather-location-status');
 if(status){
  status.textContent=locale==='en'
   ?`Active location: ${displayName} (${Number(loc.latitude).toFixed(2)}°, ${Number(loc.longitude).toFixed(2)}°) · Source: Open-Meteo`
   :`현재 설정된 위치: ${displayName} (${Number(loc.latitude).toFixed(2)}°, ${Number(loc.longitude).toFixed(2)}°) · 데이터 출처: Open-Meteo`;
 }
 const profileSummary=$('#profile-weather-location-summary');
 if(profileSummary){
  profileSummary.textContent=locale==='en'?`Weather location: ${displayName}`:`날씨 위치: ${displayName}`;
 }
 updateCalendarFooter();
}

function initializeWeatherSettings(){
 const toggles=[$('#weather-display-toggle'),$('#profile-weather-display-toggle')].filter(Boolean);
 for(const toggle of toggles){
  toggle.checked=isWeatherEnabled();
  toggle.onchange=()=>{
   setWeatherEnabled(toggle.checked);
   updateWeatherSettingsUI();
   if(toggle.checked)loadWeatherForecast();
   else renderCalendar();
  };
 }
 const select=$('#weather-location-select');
 if(select){
  select.onchange=()=>{
   const chosen=WEATHER_PRESET_LOCATIONS.find(p=>p.id===select.value);
   if(!chosen)return;
   const saved=saveWeatherLocation(chosen);
   const results=$('#weather-location-results');
   if(results){results.hidden=true;results.innerHTML='';}
   toast(locale==='en'?`Weather location set to ${saved.nameEn}.`:`날씨 위치를 ‘${saved.name}’(으)로 설정했어요.`);
   loadWeatherForecast(saved);
  };
 }
 const queryInput=$('#weather-location-query');
 const searchBtn=$('#weather-location-search-btn');
 const resultsBox=$('#weather-location-results');
 let searchResults=[];
 const runSearch=async()=>{
  const q=queryInput?.value.trim()||'';
  if(!q){
   if(resultsBox){resultsBox.hidden=true;resultsBox.innerHTML='';}
   return;
  }
  if(searchBtn)searchBtn.disabled=true;
  if(resultsBox){
   resultsBox.hidden=false;
   resultsBox.innerHTML=`<p class="muted small weather-search-msg">${locale==='en'?'Searching locations…':'위치를 검색하는 중…'}</p>`;
  }
  try{
   let list=[];
   try{
    const res=await api(`/api/weather/locations?q=${encodeURIComponent(q)}&lang=${locale}`);
    list=res.results||[];
   }catch{
    const res=await fetch(buildOpenMeteoGeocodingUrl(q,locale));
    if(res.ok){
     const raw=await res.json();
     list=(raw.results||[]).map(item=>({
      id:`geo:${item.id||`${Number(item.latitude).toFixed(4)},${Number(item.longitude).toFixed(4)}`}`,
      name:String(item.name||'').trim(),
      nameEn:String(item.name||'').trim(),
      admin1:String(item.admin1||'').trim(),
      country:String(item.country||'').trim(),
      latitude:Number(Number(item.latitude).toFixed(4)),
      longitude:Number(Number(item.longitude).toFixed(4)),
      timezone:String(item.timezone||'Asia/Seoul')
     }));
    }
   }
   searchResults=list;
   if(!resultsBox)return;
   if(!list.length){
    resultsBox.innerHTML=`<p class="muted small weather-search-msg">${locale==='en'?'No matching locations found.':'검색 결과가 없어요. 다른 도시 이름으로 검색해 보세요.'}</p>`;
    return;
   }
   resultsBox.innerHTML=list.map((item,idx)=>{
    const sub=[item.admin1,item.country].filter(Boolean).join(' · ');
    return `<button type="button" class="weather-location-result-btn" data-weather-loc-idx="${idx}"><strong>${esc(locale==='en'?(item.nameEn||item.name):item.name)}</strong>${sub?`<span>${esc(sub)}</span>`:''}</button>`;
   }).join('');
  }catch(err){
   if(resultsBox)resultsBox.innerHTML=`<p class="form-error small">${esc(err.message)}</p>`;
  }finally{
   if(searchBtn)searchBtn.disabled=false;
  }
 };
 if(searchBtn)searchBtn.onclick=runSearch;
 if(queryInput){
  queryInput.onkeydown=e=>{
   if(e.key==='Enter'){e.preventDefault();runSearch();}
  };
 }
 if(resultsBox){
  resultsBox.onclick=e=>{
   const btn=e.target.closest('[data-weather-loc-idx]');
   if(!btn)return;
   const chosen=searchResults[Number(btn.dataset.weatherLocIdx)];
   if(!chosen)return;
   const saved=saveWeatherLocation(chosen);
   resultsBox.hidden=true;
   resultsBox.innerHTML='';
   if(queryInput)queryInput.value='';
   toast(locale==='en'?`Weather location set to ${getWeatherLocationDisplayName(saved,'en')}.`:`날씨 위치를 ‘${getWeatherLocationDisplayName(saved,'ko')}’(으)로 설정했어요.`);
   loadWeatherForecast(saved);
  };
 }
 const geoBtn=$('#weather-geolocate-btn');
 if(geoBtn){
  geoBtn.onclick=()=>{
   if(!('geolocation' in navigator)){
    toast(locale==='en'?'Geolocation is not supported by this browser.':'이 브라우저에서는 현재 위치 기능을 지원하지 않아요.');
    return;
   }
   geoBtn.disabled=true;
   navigator.geolocation.getCurrentPosition(pos=>{
    geoBtn.disabled=false;
    const tz=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Seoul';
    const saved=saveWeatherLocation({
     id:'gps',
     name:'현재 위치',
     nameEn:'Current location',
     latitude:pos.coords.latitude,
     longitude:pos.coords.longitude,
     timezone:tz
    });
    toast(locale==='en'?'Weather location updated to your current location.':'현재 위치로 날씨 설정을 변경했어요.');
    loadWeatherForecast(saved);
   },()=>{
    geoBtn.disabled=false;
    toast(locale==='en'?'Could not access your current location. Please check browser permissions.':'현재 위치를 가져올 수 없어요. 위치 권한을 확인하거나 도시를 검색해 주세요.');
   },{enableHighAccuracy:false,timeout:8000,maximumAge:300000});
  };
 }
 updateWeatherSettingsUI();
 const hourlyDialog=$('#weather-hourly-dialog');
 if(hourlyDialog&&!('closedBy' in HTMLDialogElement.prototype)){
  hourlyDialog.addEventListener('click',event=>{
   if(event.target!==hourlyDialog)return;
   const rect=hourlyDialog.getBoundingClientRect();
   const isDialogContent=rect.top<=event.clientY&&event.clientY<=rect.top+rect.height&&rect.left<=event.clientX&&event.clientX<=rect.left+rect.width;
   if(isDialogContent)return;
   hourlyDialog.close();
  });
 }
 document.addEventListener('click',e=>{
  const badge=e.target.closest('[data-weather-date]');
  if(!badge)return;
  e.stopPropagation();
  openWeatherHourlyDialog(badge.dataset.weatherDate);
 });
}

function openWeatherHourlyDialog(date){
 const entry=weatherForecast[date];
 const dialog=$('#weather-hourly-dialog');
 if(!entry||!dialog)return;
 const d=new Date(`${date}T12:00:00`);
 const locName=getWeatherLocationDisplayName(weatherLocation,locale);
 const locEl=$('#weather-hourly-location');
 if(locEl)locEl.textContent=locName;
 const titleEl=$('#weather-hourly-title');
 if(titleEl)titleEl.textContent=locale==='en'?`${dateLabel(d)} · Hourly Forecast`:`${dateLabel(d)} 시간대별 날씨`;
 const summaryEl=$('#weather-daily-summary');
 if(summaryEl){
  const condText=locale==='en'?(entry.labelEn||entry.label):entry.label;
  const probPart=entry.rainProbability!==null&&entry.rainProbability!==undefined&&(entry.showRainProbability||entry.rainProbability>0)
   ?`<span class="weather-summary-prob">💧 ${locale==='en'?`Rain ${entry.rainProbability}%`:`강수확률 ${entry.rainProbability}%`}</span>`
   :'';
  const tempPart=entry.tempMin!==null&&entry.tempMax!==null
   ?`<span class="weather-summary-temp">${locale==='en'?`Low ${entry.tempMin}° / High ${entry.tempMax}°`:`최저 ${entry.tempMin}° / 최고 ${entry.tempMax}°`}</span>`
   :'';
  summaryEl.innerHTML=`<div class="weather-summary-main"><span class="weather-summary-emoji" aria-hidden="true">${entry.emoji}</span><strong>${esc(condText)}</strong></div><div class="weather-summary-meta">${probPart}${tempPart}</div>`;
 }
 const now=new Date();
 const nowHourKey=`${dateKey(now)}T${String(now.getHours()).padStart(2,'0')}:00`;
 const listEl=$('#weather-hourly-list');
 if(listEl){
  listEl.innerHTML=renderHourlyWeatherItemsHtml(entry,locale,nowHourKey);
 }
 dialog.showModal();
 const activeRow=listEl?.querySelector('.is-now');
 if(activeRow&&typeof activeRow.scrollIntoView==='function'){
  activeRow.scrollIntoView({block:'center'});
 }else if(listEl){
  listEl.scrollTop=0;
 }
}

// Phones hide lunar dates until someone turns them on; an explicit choice always wins.
function lunarDatesEnabled(){
 if(getActiveRegion()!=='KR')return false;
 let saved=null;
 try{saved=localStorage.getItem('moa_lunar_dates');}catch{}
 return saved==null?!mobileCalendar.matches:saved!=='false';
}
function renderLunarLabel(date,kind='day'){
 if(!lunarDatesEnabled())return '';
 const compact=kind==='month'||kind==='week',text=formatKoreanLunarDate(date,locale,compact);
 if(!text)return '';
 return `<span class="lunar-date lunar-date-${kind}" title="${esc(formatKoreanLunarDate(date,locale))}">${esc(text)}</span>`;
}
function initializeLunarSettings(){
 const toggles=[$('#lunar-display-toggle'),$('#profile-lunar-display-toggle')].filter(Boolean);
 for(const toggle of toggles){
  toggle.checked=lunarDatesEnabled();toggle.disabled=getActiveRegion()!=='KR';
  mobileCalendar.addEventListener('change',()=>{toggle.checked=lunarDatesEnabled();});
  toggle.onchange=()=>{
   try{localStorage.setItem('moa_lunar_dates',String(toggle.checked));}catch{}
   for(const other of toggles)other.checked=toggle.checked;
   renderCalendar();
  };
 }
 if(getActiveRegion()!=='KR'){
  for(const id of ['#lunar-display-description','#profile-lunar-display-description']){
   const description=$(id);if(description)description.textContent=translateMessage('지역을 대한민국으로 설정하면 사용할 수 있어요.');
  }
 }
}

// The events one day shows when a week has room for `count` rows, and how many are left for "+N".
function visibleDaySlots(daySlots,count,total){
 const slots=daySlots.slice(0,count);
 while(slots.length>0&&!slots[slots.length-1])slots.pop();
 return {slots,hidden:total-slots.filter(Boolean).length};
}

// The most events per day that still keep a whole month on screen. Only busy weeks grow, and where that lets
// more events show, quiet weeks shrink from rowMin to compactMin to make room.
function fitMonthRows(weeks,{available,visibleCount,rowMin,compactMin=rowMin,row}){
 const fallback={count:visibleCount,rowMin};
 if(!row)return fallback;
 const contentHeight=({keys,events:weekEvents,totals,hasDetail},count)=>Math.max(...allocateWeekSlots(keys,weekEvents,count).map((daySlots,col)=>{
  const {slots,hidden}=visibleDaySlots(daySlots,count,totals[col]);
  return row.base+(hasDetail?row.detail:0)+slots.length*row.slot+(hidden>0?row.more:0);
 }));
 const shown=weeks.filter(week=>week.inMonth);
 for(let count=MAX_MONTH_ROWS;count>visibleCount;count--){
  const heights=shown.map(week=>contentHeight(week,count));
  for(const min of [rowMin,compactMin]){
   if(heights.reduce((sum,height)=>sum+Math.max(min,height),0)<=available)return {count,rowMin:min};
  }
 }
 return fallback;
}
const monthLayoutKey=layout=>JSON.stringify([layout.weeks,...monthSections.map(weeks=>fitMonthRows(weeks,layout))]);

function renderMonthView(){
 const layout=monthGridLayout();
 monthSections=[];
 const currentFirst=new Date(month.getFullYear(),month.getMonth(),1);
 const nextMonth=new Date(month.getFullYear(),month.getMonth()+1,1);
 const todayKeyStr=todayKey();

 const renderGridSection=(targetMonth,weekCount,{inNextMonth=false,padBefore=null,padAfter=null,extraClass=''}={})=>{
  const first=new Date(targetMonth.getFullYear(),targetMonth.getMonth(),1);
  const start=new Date(first.getFullYear(),first.getMonth(),1-first.getDay());
  const days=Array.from({length:weekCount*7},(_,i)=>{
   const d=new Date(start);
   d.setDate(start.getDate()+i);
   const key=dateKey(d);
   const isPad=(padBefore&&d<padBefore)||(padAfter&&d>=padAfter);
   return {d,key,isPad,items:isPad?[]:dayEvents(key),holiday:isPad?null:getHoliday(key)};
  });

  const weeks=[],weekHasDetail=[];
  for(let w=0;w<weekCount;w++){
   const weekDays=days.slice(w*7,w*7+7);
   weekHasDetail.push(weekDays.some(day=>!day.isPad&&(day.holiday||renderLunarLabel(day.key,'month'))));
   const weekKeys=weekDays.map(day=>day.key);
   const activeDays=weekDays.filter(day=>!day.isPad);
   const rangeStart=activeDays[0]?.key;
   const rangeEnd=activeDays[activeDays.length-1]?.key;
   const weekEvents=rangeStart&&rangeEnd?events.filter(e=>{
    const {startKey,endKey}=getEventRange(e);
    return startKey<=rangeEnd&&endKey>=rangeStart;
   }):[];
   weeks.push({
    keys:weekKeys,events:weekEvents,totals:weekDays.map(day=>day.items.length),hasDetail:weekHasDetail[w],
    inMonth:activeDays.some(({d})=>d.getMonth()===targetMonth.getMonth()),
   });
  }
  monthSections.push(weeks);
  const {count:visibleCount,rowMin}=fitMonthRows(weeks,layout);
  const weekAllocations=weeks.map(week=>allocateWeekSlots(week.keys,week.events,visibleCount));

  const styleParts=[];
  if(rowMin)styleParts.push(`--month-row-min:${rowMin}px`);
  if(layout.extended)styleParts.push(`flex:${weekCount} 0 auto`);
  const styleAttr=styleParts.length?` style="${styleParts.join(';')}"`:'';

  const monthNumber=targetMonth.getMonth()+1;
  return `<div class="month-grid ${layout.extended?'is-extended':''} ${extraClass}"${styleAttr}>${days.map((day,i)=>{
   if(day.isPad){
    if(inNextMonth&&i===0)return `<div class="day outside day-pad day-pad-month" aria-hidden="true"><span class="month-big-number">${monthNumber}</span></div>`;
    return '<div class="day outside day-pad" aria-hidden="true"></div>';
   }
   const {d,key,items,holiday}=day;
   const col=i%7;
   const weekIndex=Math.floor(i/7);
   const daySlots=weekAllocations[weekIndex][col]||[];

   const {slots:visibleSlots,hidden:hiddenCount}=visibleDaySlots(daySlots,visibleCount,items.length);
   const holidayClass=holiday?'is-holiday':d.getDay()===6?'is-saturday':'';
   const isTargetMonth=d.getMonth()===targetMonth.getMonth()&&d.getFullYear()===targetMonth.getFullYear();
   const isOutside=!isTargetMonth;
   const isNextMonthDay=inNextMonth&&isTargetMonth;
   const showWeather=!isOutside&&key>=todayKeyStr;
   const rowStart=col===0||(col>0&&days[i-1].isPad);
   const rowEnd=col===6||(col<6&&days[i+1].isPad);
   const nextPad=days.slice(i,i+7-col).findIndex(cell=>cell.isPad);
   const rowSpan=nextPad<0?7-col:nextPad;
   const showMonthWatermark=inNextMonth&&i===0;

   return `<div class="day ${isOutside?'outside':''} ${isNextMonthDay?'next-month':''} ${showMonthWatermark?'has-month-watermark':''} ${key===selected?'selected':''} ${holidayClass}" data-date-cell="${key}" data-drop-date="${key}">
    ${showMonthWatermark?`<span class="month-big-number is-watermark" aria-hidden="true">${monthNumber}</span>`:''}
    <div class="day-header-row">
     <div class="calendar-date-pair">
      <button class="day-number ${key===todayKeyStr?'is-today':''}" data-date="${key}" aria-label="${key}${holiday?` (${holiday})`:''} 일정 보기" aria-pressed="${key===selected}">${d.getDate()}${noteDateMarker(key)}</button>
      ${showWeather?renderWeatherBadge(key,'month'):''}
     </div>
     <div class="calendar-date-detail ${weekHasDetail[weekIndex]?'is-reserved':''}">
      ${isOutside?'':renderLunarLabel(key,'month')}
      ${holiday?`<span class="day-holiday-name" title="${esc(holiday)}">${esc(holiday)}</span>`:''}
     </div>
    </div>
    <div class="day-events">
      ${visibleSlots.map(e=>e?renderEventPill(e,true,key,{col,rowStart,rowEnd,rowSpan}):'<div class="event-pill-spacer" aria-hidden="true"></div>').join('')}
      ${hiddenCount>0?`<button class="more-events" data-date="${key}" aria-label="${key}의 모든 일정 보기">+${hiddenCount}개</button>`:''}
    </div>
   </div>`;
  }).join('')}</div>`;
 };

 const weekdaysHtml=`<div class="weekdays">${dayNames.map(d=>`<span>${d}</span>`).join('')}</div>`;
 if(!layout.extended){
  $('#calendar').innerHTML=`${weekdaysHtml}${renderGridSection(month,layout.weeks)}`;
  lastMonthLayoutKey=monthLayoutKey(layout);
  return;
 }

 const currentWeeks=layout.currentWeeks||Math.ceil((currentFirst.getDay()+new Date(month.getFullYear(),month.getMonth()+1,0).getDate())/7);
 const nextWeeks=layout.nextWeeks||Math.ceil((nextMonth.getDay()+new Date(nextMonth.getFullYear(),nextMonth.getMonth()+1,0).getDate())/7);
 const nextMonthLabel=nextMonth.toLocaleDateString(locale,{month:'long'});
 const dividerHtml=`<div class="month-divider" role="heading" aria-level="3"><span class="month-divider-label">${esc(nextMonthLabel)}</span></div>`;
 $('#calendar').innerHTML=`${weekdaysHtml}${renderGridSection(month,currentWeeks,{padAfter:nextMonth,extraClass:'is-current-month'})}${dividerHtml}${renderGridSection(nextMonth,nextWeeks,{inNextMonth:true,padBefore:nextMonth,extraClass:'is-next-month'})}`;
 lastMonthLayoutKey=monthLayoutKey(layout);
}

function isAssigneeView(){
 return showAssigneeLanes&&!sandboxMode&&viewMode!=='month';
}

function getAssigneeRoster(id){
 if(assigneeRosters.has(id))return assigneeRosters.get(id);
 const roster={};
 assigneeRosters.set(id,roster);
 roster.promise=api('/api/calendars/'+id+'/members').then(members=>{
  roster.members=members;
 }).catch(()=>{
  roster.failed=true;
 }).then(()=>{
  if(assigneeRosters.get(id)===roster&&current?.id===id&&isAssigneeView())renderCalendar();
 });
 return roster;
}

function renderAssigneeView(){
 const container=$('#calendar');
 if(!selectedCalendarIds.has(current.id)){
  container.innerHTML='<p class="assignee-view-status">'+laneCopy.hiddenCalendar+'</p>';
  return;
 }
 const roster=getAssigneeRoster(current.id);
 if(!roster.members){
  container.innerHTML='<div class="assignee-view-status" role="status">'+
    (roster.failed?laneCopy.loadError+' <button type="button" class="secondary">'+laneCopy.retry+'</button>':laneCopy.loading)+'</div>';
  if(roster.failed)container.querySelector('button').onclick=()=>{
   assigneeRosters.delete(current.id);
   renderCalendar();
  };
  return;
 }
 const period=lanePeriod(selected,viewMode==='week');
 const key=[current.id,period.start,period.days].join('/');
 const previous=container.querySelector('.assignee-timeline');
 const priorScroll=previous&&key===laneScrollKey?previous.scrollLeft:null;
 if(key!==laneScrollKey){
  laneScroll=(period.offset+8/24)*period.dayWidth;
  laneScrollKey=key;
 }
 const laneEvents=events.filter(event=>event.calendar_id===current.id);
 const editable=!calendarIsReadOnly(current)&&navigator.onLine!==false;
 container.innerHTML=renderAssigneeLanes({
  period,members:roster.members,events:laneEvents,
  copy:laneCopy,language:locale,editable,label:laneCopy.timeline+' · '+current.name,
 });
 const timeline=container.querySelector('.assignee-timeline');
 timeline.scrollLeft=priorScroll??laneScroll;
 timeline.onscroll=()=>{if(key===laneScrollKey)laneScroll=timeline.scrollLeft;};
 if(editable)bindLaneDrag(timeline,laneEvents,period,saveLaneDrop);
}

async function saveLaneDrop(event,update){
 try{
  await api('/api/calendars/'+event.calendar_id+'/events/'+event.id,'PUT',withUtcEventPayload({
   title:event.title,start:update.start,end:update.end,color:event.color,
   all_day:event.all_day,category:event.category||'',notes:event.notes||'',
   version:event.version,assignee_id:update.assignee_id,
  }));
  toast(laneCopy.saved);
 }catch(error){
  toast(error.status===409?laneCopy.conflict:error.message);
 }
 await loadAllSelectedEvents();
 renderCalendar();
}

// Re-fit the month grid when the window size changes the row count or events per cell.
window.addEventListener('resize',()=>{
 clearTimeout(monthResizeTimer);
 monthResizeTimer=setTimeout(()=>{
  if(!current||viewMode!=='month'||!$('#calendar')||$('#calendar').closest('[hidden]'))return;
  if(monthLayoutKey(monthGridLayout())!==lastMonthLayoutKey){renderMonthView();attachEventInteractions();}
 },150);
});

// Heights in the month grid, as laid out by style.css: an empty cell, each event, the "+N" button, and the
// holiday line that phones put under the date.
const MONTH_ROWS={
 desktop:{rowMin:100,compactMin:72,visibleCount:2,row:{base:41,slot:24,more:21,detail:0}},
 tablet:{rowMin:105,visibleCount:3,row:{base:41,slot:24,more:21,detail:0}},
 phone:{rowMin:64,visibleCount:2,row:{base:32,slot:20,more:24,detail:14}},
};
const MAX_MONTH_ROWS=12;

// Desktop month grid runs through the following month. Each month may use the height of the calendar column;
// rows keep a readable minimum height, so the column scrolls on to the next month.
// available: the height the weeks of one month can take without scrolling. visibleCount: shown however small the screen.
function monthGridLayout(){
 const cal=$('#calendar'),desktop=fillCalendar.matches;
 const sizes=desktop?MONTH_ROWS.desktop:mobileCalendar.matches?MONTH_ROWS.phone:MONTH_ROWS.tablet;
 const weekdaysH=cal?.querySelector('.weekdays')?.getBoundingClientRect().height||(desktop?39:30);
 const section=document.querySelector('.calendar-section');
 if(!desktop||!section||!cal){
  const fallback={weeks:6,currentWeeks:6,nextWeeks:0,extended:false,...sizes,available:0};
  if(desktop||!cal)return {...fallback,row:null};
  // The layout height, unlike innerHeight, does not change while the browser's address bar slides away.
  const covered=['.mobile-bottom-nav','.site-footer'].reduce((sum,selector)=>{
   const bar=document.querySelector(selector);
   return sum+(bar&&getComputedStyle(bar).position==='fixed'?bar.getBoundingClientRect().height:0);
  },0);
  const top=cal.getBoundingClientRect().top+window.scrollY;
  return {...fallback,available:document.documentElement.clientHeight-covered-top-weekdaysH};
 }
 const first=new Date(month.getFullYear(),month.getMonth(),1);
 const nextFirst=new Date(month.getFullYear(),month.getMonth()+1,1);
 const daysIn=offset=>new Date(month.getFullYear(),month.getMonth()+offset+1,0).getDate();
 const currentWeeks=Math.ceil((first.getDay()+daysIn(0))/7);
 const nextWeeks=Math.ceil((nextFirst.getDay()+daysIn(1))/7);
 const calTop=cal.getBoundingClientRect().top-section.getBoundingClientRect().top+section.scrollTop;
 return {weeks:currentWeeks+nextWeeks,currentWeeks,nextWeeks,extended:true,...sizes,available:section.clientHeight-calTop-weekdaysH};
}

function renderWeekView(){
 const selDate=new Date(`${selected}T12:00:00`);
 const dayOfWeek=selDate.getDay();
 const weekStart=new Date(selDate);
 weekStart.setDate(selDate.getDate()-dayOfWeek);

 $('#calendar').innerHTML=`<div class="week-grid">${Array.from({length:7},(_,i)=>{
  const d=new Date(weekStart);
  d.setDate(weekStart.getDate()+i);
  const key=dateKey(d),items=dayEvents(key),holiday=getHoliday(key);
  const todayStr=todayKey();
  const isToday=key===todayStr;
  const holidayClass=holiday?'is-holiday':d.getDay()===6?'is-saturday':'';
  const showWeather=key>=todayStr;
  return `<div class="week-col ${key===selected?'is-selected':''} ${holidayClass}" data-date-cell="${key}" data-drop-date="${key}">
   <div class="week-col-header">
     <div class="day-name">${dayNames[i]}</div>
     <div class="calendar-date-pair">
     <button class="day-num ${isToday?'is-today':''}" data-date="${key}" aria-label="${key}${holiday?` (${holiday})`:''} 선택" aria-pressed="${key===selected}">${d.getDate()}${noteDateMarker(key)}</button>
     ${showWeather?renderWeatherBadge(key,'week'):''}
     </div>
     <div class="calendar-date-detail">
     ${renderLunarLabel(key,'week')}
     ${holiday?`<div class="week-holiday-name" title="${esc(holiday)}">${esc(holiday)}</div>`:''}
     </div>
   </div>
   <div class="week-col-events">
     ${items.map(e=>renderEventPill(e)).join('')}
     ${showFreeSlots?renderWeekFreeSlotsHtml(key,items):''}
   </div>
  </div>`;
 }).join('')}</div>`;
}

function renderDayView(){
 const selDate=new Date(`${selected}T12:00:00`);
 const items=dayEvents(selected);
 const holiday=getHoliday(selected);
 const holidayBadge=holiday?`<span class="agenda-holiday-badge">${esc(holiday)}</span>`:'';

 if(mobileCalendar.matches){
  $('#calendar').innerHTML=`<div class="day-view-container compact-day-view"><div class="day-view-header"><div class="day-view-title">${dateLabel(selDate)}${holidayBadge}${renderWeatherBadge(selected,'day')}${renderLunarLabel(selected,'day')} ${noteDateMarker(selected)} <span class="count">${items.length}개</span></div><button class="icon" id="mobile-day-add" aria-label="선택한 날짜에 일정 추가">＋</button></div><div class="compact-day-events">${items.length?items.map(e=>renderDayEventCard(e,true)).join(''):'<p class="muted small">아직 일정이 없어요. 새 약속을 추가해 보세요.</p>'}</div></div>`;
  $('#mobile-day-add').disabled=!defaultCalendar();
  $('#mobile-day-add').onclick=()=>openEvent(null);
  return;
 }
 const hours=Array.from({length:24},(_,i)=>i);
 $('#calendar').innerHTML=`<div class="day-view-container">
   <div class="day-view-header">
     <div class="day-view-title">${dateLabel(selDate)}${holidayBadge}${renderWeatherBadge(selected,'day')}${renderLunarLabel(selected,'day')} ${noteDateMarker(selected)} 일정 목록</div>
     <span class="count">${items.length}개</span>
   </div>
   <div class="day-all-day-lane" data-drop-date="${selected}"><span class="day-all-day-label">하루 종일</span><div class="day-all-day-events">${items.filter(e=>e.all_day).map(e=>renderEventPill(e)).join('')||'<span class="muted small">일정 없음</span>'}</div></div>
   <div class="day-slots">
     ${hours.map(h=>{
       const hourStr=String(h).padStart(2,'0');
       const slotEvents=items.filter(e=>{
        if(e.all_day)return false;
        const eStartDate=e.start.slice(0,10),eEndDate=e.end.slice(0,10);
        const startH=parseInt(e.start.slice(11,13),10),startM=parseInt(e.start.slice(14,16),10)||0;
        let endH=parseInt(e.end.slice(11,13),10),endM=parseInt(e.end.slice(14,16),10)||0;
        if(isNaN(endH))endH=startH+1;
        const startMin=eStartDate<selected?0:startH*60+startM;
        let endMin=eEndDate>selected?1440:endH*60+endM;
        if(endMin<=startMin)endMin=startMin+60;
        return startMin < (h+1)*60 && endMin > h*60;
       });
       return `<div class="day-slot">
         <div class="day-slot-time">${hourStr}:00</div>
         <div class="day-slot-content" data-drop-date="${selected}" data-drop-hour="${hourStr}" data-slot-hour="${h}">
           ${slotEvents.map(e=>{
             const eStartDate=e.start.slice(0,10),eEndDate=e.end.slice(0,10);
             const startH=parseInt(e.start.slice(11,13),10),startM=parseInt(e.start.slice(14,16),10)||0;
             let endH=parseInt(e.end.slice(11,13),10),endM=parseInt(e.end.slice(14,16),10)||0;
             if(isNaN(endH))endH=startH+1;
             const startMin=eStartDate<selected?0:startH*60+startM;
             let endMin=eEndDate>selected?1440:endH*60+endM;
             if(endMin<=startMin)endMin=startMin+60;
             const isStart=eStartDate===selected?h===Math.floor(startMin/60):h===0;
             const isEnd=eEndDate===selected?h===Math.floor((endMin-1)/60):h===23;
             return renderDayEventCard(e,false,{isStart,isEnd,hour:h});
           }).join('')}
         </div>
       </div>`;
     }).join('')}
   </div>
 </div>`;
}

async function toggleEventCompleted(eventId, e){
 if(e){e.stopPropagation();e.preventDefault();}
 const ev=events.find(item=>item.id===eventId);
 if(!ev)return;
 const calId=ev.calendar_id||current?.id;
 if(!calId)return;
 const cal=calendars.find(c=>c.id===calId);
 if(calendarIsReadOnly(cal))return;
 const next=!ev.completed;
 ev.completed=next; // Optimistic update
 renderCalendar();
 try{
  await api(`/api/calendars/${calId}/events/${ev.id}`,'PUT',{
   ...ev,
   is_todo:true,
   completed:next,
   version:ev.version
  });
 }catch(err){
  ev.completed=!next; // Revert on failure
  renderCalendar();
  toast(err.message);
 }
}

function renderTodoCheck(e, extraClass=""){
 if(!e.is_todo)return "";
 return `<span class="todo-check-btn ${extraClass} ${e.completed?"checked":""}" data-todo-check="${e.id}" role="checkbox" aria-checked="${Boolean(e.completed)}" title="${e.completed?"완료됨":"미완료"}" aria-label="${e.completed?"완료됨":"미완료"}"></span>`;
}

function renderEventPill(e,isMonthView=false,monthKey='',meta={}){
 const isSelected=selectedEvent?.id===e.id;
 const todoClass=e.is_todo?"is-todo":"";
 const completedClass=e.completed?"is-completed":"";
 const cancelledClass=e.is_cancelled?"is-cancelled":"";
 const eventColor=esc(e.color||'sage');
 if(isMonthView){
  const {startKey,endKey,multiDay}=typeof getEventRange==='function'?getEventRange(e):(()=>{
   const sKey=(e.start||'').slice(0,10);
   const eStr=e.end||e.start||'';
   const eKey=/^00:00(?::00(?:\.000)?)?$/.test(eStr.slice(11))?(typeof shiftDate==='function'?shiftDate(eStr.slice(0,10),-1):eStr.slice(0,10)):eStr.slice(0,10);
   const safeEKey=eKey<sKey?sKey:eKey;
   return {startKey:sKey,endKey:safeEKey,multiDay:safeEKey>sKey};
  })();
  const col=meta?.col??-1;
  const isWeekStart=col===0||Boolean(meta?.rowStart);
  const isWeekEnd=col===6||Boolean(meta?.rowEnd);
  const weekRowClass=multiDay?`${isWeekStart?' week-row-start':''}${isWeekEnd?' week-row-end':''}`:'';
  const segmentClass=multiDay?` multi-day-segment ${monthKey===startKey?'segment-start':monthKey===endKey?'segment-end':'segment-middle'}${weekRowClass}`:'';
  const startTimeKo=e.all_day?'':formatKoreanTime(e.start);
  const showTitle=monthKey===startKey||!multiDay||isWeekStart;
  const showTime=(monthKey===startKey)&&Boolean(startTimeKo);
  // The title belongs to the first cell but may use every cell the bar covers in this week.
  let span=1;
  if(multiDay&&showTitle&&col>=0)while(col+span<=6&&span<(meta.rowSpan??7)&&shiftDate(monthKey,span)<=endKey)span++;
  const label=`${renderTodoCheck(e)}<span class="event-title">${esc(e.title)}</span>${showTime?`<small class="event-pill-time">${startTimeKo}</small>`:''}`;
  return `<button draggable="true" class="event-pill ${eventColor}${segmentClass} ${isSelected?'selected-event':''} ${todoClass} ${completedClass} ${cancelledClass}" data-event="${e.id}" aria-selected="${isSelected?'true':'false'}" aria-label="${esc(e.title)}" title="${esc(e.title)}${startTimeKo?` (${startTimeKo})`:''}">
   ${!showTitle?'':span>1?`<span class="event-bar-label" style="--bar-days:${span}">${label}</span>`:label}
  </button>`;
 }
 return `<button draggable="true" class="event-pill ${eventColor} ${isSelected?'selected-event':''} ${todoClass} ${completedClass} ${cancelledClass}" data-event="${e.id}" aria-selected="${isSelected?'true':'false'}" aria-label="${esc(e.title)}" title="${esc(e.title)}${e.category?` [${esc(e.category)}]`:''}">
  ${e.category?`<span class="category-badge">${esc(e.category)}</span>`:''}
  ${renderTodoCheck(e)}<span class="event-title">${esc(e.title)}</span>
  <small>${e.all_day?'하루 종일':(e.end&&e.end.slice(11)!==e.start.slice(11)?`${e.start.slice(11)}~${e.end.slice(11)}`:e.start.slice(11))}</small>
 </button>`;
}

function renderDayEventCard(e,compact=false,spanInfo={isStart:true,isEnd:true,hour:0}){
 const isSelected=selectedEvent?.id===e.id;
 const todoClass=e.is_todo?"is-todo":"";
 const completedClass=e.completed?"is-completed":"";
 const cancelledClass=e.is_cancelled?"is-cancelled":"";
 const eventColor=esc(e.color||'sage');
 const {isStart=true,isEnd=true,hour=0}=spanInfo||{};
 const isMultiHour=!isStart||!isEnd;
 const spanClass=isMultiHour?(isStart?'event-span-start':isEnd?'event-span-end':'event-span-middle'):'';
 const hourStr=String(hour).padStart(2,'0');

 if(compact){
  const reorderable=canReorderEvent(e);
  return `<button type="button" class="day-event-card compact-event-card ${eventColor} ${isSelected?'selected-event':''} ${todoClass} ${completedClass} ${cancelledClass}" data-event="${e.id}" aria-selected="${isSelected?'true':'false'}" title="${esc(e.title)}" aria-label="${esc(e.title)}">
   <div class="day-event-info ${e.is_todo?'todo-day-info':''}">
    ${e.category?`<span class="agenda-category">${esc(e.category)}</span>`:''}
    ${renderTodoCheck(e)}<strong>${esc(e.title)}</strong>
    ${e.is_todo?(e.all_day?'':`<small class="todo-inline-time">${formatKoreanTime(e.start)}</small>`):`<small>${e.start.slice(11)} ~ ${e.end.slice(11)}</small>`}
   </div>
   ${e.notes?`<small class="muted">${esc(e.notes)}</small>`:''}
   ${reorderable?`<div class="compact-reorder-controls"><span role="button" tabindex="0" class="compact-reorder-btn" data-reorder-move="up" data-reorder-event="${e.id}" aria-label="위로 이동">↑</span><span role="button" tabindex="0" class="compact-reorder-btn" data-reorder-move="down" data-reorder-event="${e.id}" aria-label="아래로 이동">↓</span></div>`:''}
  </button>`;
 }

 if(!isStart){
  return `<div draggable="false" class="day-event-card ${spanClass} ${eventColor} ${isSelected?'selected-event':''} ${todoClass} ${completedClass} ${cancelledClass}" data-event="${e.id}" aria-selected="${isSelected?'true':'false'}" title="${esc(e.title)} (${e.start.slice(11)} ~ ${e.end.slice(11)})" aria-label="${esc(e.title)}">
   <div class="day-event-info">
    <span class="event-span-indicator" aria-hidden="true">↳</span>
    <strong>${esc(e.title)}</strong>
    <small class="event-span-status">${isEnd?`(~ ${e.end.slice(11)} 종료)`:`(${hourStr}:00 ~ ${String(hour+1).padStart(2,'0')}:00 진행 중)`}</small>
   </div>
   ${isEnd?`<div class="event-resize-handle" data-resize-event="${e.id}" title="드래그하여 일정 종료 시간 조정"></div>`:''}
  </div>`;
 }

 return `<div draggable="true" class="day-event-card ${spanClass} ${eventColor} ${isSelected?'selected-event':''} ${todoClass} ${completedClass} ${cancelledClass}" data-event="${e.id}" aria-selected="${isSelected?'true':'false'}" title="${esc(e.title)}" aria-label="${esc(e.title)}">
  <div class="day-event-info ${e.is_todo?'todo-day-info':''}">
   ${e.category?`<span class="agenda-category">${esc(e.category)}</span>`:''}
   ${renderTodoCheck(e)}<strong>${esc(e.title)}</strong>
   ${e.is_todo?(e.all_day?'':`<small class="todo-inline-time">${formatKoreanTime(e.start)}</small>`):`<small class="event-time-range">${e.start.slice(11)} ~ ${e.end.slice(11)}</small>`}
  </div>
  ${e.notes?`<small class="muted">${esc(e.notes)}</small>`:''}
  ${isEnd?`<div class="event-resize-handle" data-resize-event="${e.id}" title="드래그하여 일정 종료 시간 조정"></div>`:''}
 </div>`;
}

function setSelectedEvent(evObj){
 selectedEvent=evObj||null;
 document.querySelectorAll('[data-event]').forEach(n=>{
  const match=Boolean(selectedEvent&&n.dataset.event===selectedEvent.id);
  n.classList.toggle('selected-event',match);
  n.setAttribute('aria-selected',match?'true':'false');
 });
}

function canReorderEvent(ev){
 if(!ev||ev.sync_pending)return false;
 if(typeof calendars==='undefined'||typeof calendarIsReadOnly!=='function')return false;
 const cal=calendars.find(c=>c.id===(ev.calendar_id||current?.id));
 return Boolean(cal&&!calendarIsReadOnly(cal));
}

function clearReorderDropIndicators(){
 document.querySelectorAll('.reorder-drop-before,.reorder-drop-after').forEach(n=>{
  n.classList.remove('reorder-drop-before','reorder-drop-after');
  delete n.dataset.reorderPos;
 });
}

function getReorderContext(draggedEv,targetEv,targetEl){
 if(!draggedEv||!targetEv||draggedEv.id===targetEv.id)return null;
 if(!canReorderEvent(draggedEv)||!canReorderEvent(targetEv))return null;
 const calId=draggedEv.calendar_id||current?.id;
 if(!calId||calId!==(targetEv.calendar_id||current?.id))return null;
 const inAllDayLane=Boolean(targetEl?.closest('.day-all-day-lane'));
 const slotEl=targetEl?.closest('[data-slot-hour]');
 const dropDate=targetEl?.closest('[data-drop-date]')?.dataset.dropDate||(targetEv.start||'').slice(0,10);
 const dragDate=(draggedEv.start||'').slice(0,10);
 const targetDate=(targetEv.start||'').slice(0,10);
 if(inAllDayLane){
  if(!draggedEv.all_day||!targetEv.all_day||dragDate!==targetDate)return null;
  return {calId,dateKey:dropDate,scope:'all_day',slotHour:null};
 }
 if(slotEl){
  if(draggedEv.all_day||targetEv.all_day)return null;
  const slotHour=parseInt(slotEl.dataset.slotHour,10);
  const sameSlot=Number.isInteger(slotHour)&&Boolean(slotEl.querySelector(`[data-event="${draggedEv.id}"]`));
  if(!sameSlot)return null;
  return {calId,dateKey:dropDate,scope:'hour',slotHour};
 }
 if(dragDate!==targetDate)return null;
 return {calId,dateKey:targetDate,scope:'day',slotHour:null};
}

function getReorderSiblingIds(calId,dateKeyStr,scope='day',slotHour=null){
 const items=dayEvents(dateKeyStr).filter(e=>(e.calendar_id||current?.id)===calId&&canReorderEvent(e));
 if(scope==='all_day')return items.filter(e=>Boolean(e.all_day)).map(e=>e.id);
 if(scope==='hour'&&Number.isInteger(slotHour)){
  return items.filter(e=>{
   if(e.all_day)return false;
   const eStartDate=e.start.slice(0,10),eEndDate=e.end.slice(0,10);
   const startH=parseInt(e.start.slice(11,13),10),startM=parseInt(e.start.slice(14,16),10)||0;
   let endH=parseInt(e.end.slice(11,13),10),endM=parseInt(e.end.slice(14,16),10)||0;
   if(isNaN(endH))endH=startH+1;
   const startMin=eStartDate<dateKeyStr?0:startH*60+startM;
   let endMin=eEndDate>dateKeyStr?1440:endH*60+endM;
   if(endMin<=startMin)endMin=startMin+60;
   return startMin<(slotHour+1)*60&&endMin>slotHour*60;
  }).map(e=>e.id);
 }
 return items.map(e=>e.id);
}

async function saveEventReorder(calId,orderedIds){
 if(!calId||!Array.isArray(orderedIds)||orderedIds.length<2)return;
 const prevOrder=new Map();
 orderedIds.forEach((id,idx)=>{
  const ev=events.find(item=>item.id===id);
  if(ev){
   prevOrder.set(id,ev.sort_order??null);
   ev.sort_order=idx;
  }
 });
 renderCalendar();
 if(sandboxMode)return;
 try{
  await api(`/api/calendars/${calId}/events/reorder`,'PUT',{eventIds:orderedIds});
 }catch(err){
  prevOrder.forEach((val,id)=>{
   const ev=events.find(item=>item.id===id);
   if(ev)ev.sort_order=val;
  });
  renderCalendar();
  toast(err.message||'일정 순서를 변경하지 못했어요.');
  loadAllSelectedEvents().then(()=>renderCalendar()).catch(()=>{});
 }
}

async function moveSelectedEventOrder(evObj,delta){
 if(!canReorderEvent(evObj))return;
 const calId=evObj.calendar_id||current?.id;
 const dateKeyStr=(evObj.start||'').slice(0,10)||selected;
 const scope=(viewMode==='day'&&!mobileCalendar.matches&&evObj.all_day)?'all_day':'day';
 const siblingIds=getReorderSiblingIds(calId,dateKeyStr,scope,null);
 const nextIds=moveEventIdByStep(siblingIds,evObj.id,delta);
 if(!nextIds)return;
 await saveEventReorder(calId,nextIds);
}

// On phones the selected date's events sit below the month grid. Bring up as much of the list
// as fits while the tapped week stays visible under the sticky toolbar.
function revealMobileAgenda(){
 if(!mobileCalendar.matches||viewMode!=='month')return;
 const cell=document.querySelector(`[data-date-cell="${selected}"]`),agenda=$('#agenda-list')?.closest('.agenda');
 if(!cell||!agenda)return;
 const top=document.querySelector('.calendar-toolbar')?.offsetHeight||0;
 const covers=[...document.querySelectorAll('.mobile-bottom-nav,.site-footer')].map(el=>el.getBoundingClientRect()).filter(r=>r.height);
 const bottom=Math.min(window.innerHeight,...covers.map(r=>r.top));
 const distance=Math.min(agenda.getBoundingClientRect().bottom-bottom,cell.getBoundingClientRect().top-top-4);
 if(distance>0)window.scrollBy({top:distance,behavior:window.matchMedia('(prefers-reduced-motion:reduce)').matches?'auto':'smooth'});
}

function attachEventInteractions(){
 const selectDate=(key,reveal=true)=>{
  selected=key;
  if(mobileCalendar.matches){renderCalendar();if(reveal)revealMobileAgenda();return;}
  document.querySelectorAll('[data-date-cell]').forEach(cell=>{
   cell.classList.toggle('selected',cell.classList.contains('day')&&cell.dataset.dateCell===key);
   cell.classList.toggle('is-selected',cell.classList.contains('week-col')&&cell.dataset.dateCell===key);
  });
  document.querySelectorAll('[data-date]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.date===key)));
  renderSelectedDate();
 };
 document.querySelectorAll('[data-date]').forEach(button=>button.onclick=e=>{
  const showAll=button.classList.contains('more-events');
  e.stopPropagation();selectDate(button.dataset.date,!showAll);
  if(mobileCalendar.matches&&showAll)$('#details-panel').scrollIntoView({block:'start'});
 });
 document.querySelectorAll('[data-date-cell]').forEach(cell=>{
  cell.onclick=e=>{
   if(e.target.closest('[data-event],[data-date],[data-weather-date]'))return;
   if(selectedEvent)setSelectedEvent(null);
   selectDate(cell.dataset.dateCell);
  };
  cell.ondblclick=e=>{
   if(mobileCalendar.matches||e.target.closest('[data-event],.more-events,[data-weather-date]')||!current||current.role==='viewer')return;
   e.preventDefault();selected=cell.dataset.dateCell;
   openEvent(null,`${selected}T09:00`,`${selected}T10:00`);
  };
 });

 // Day view slots click & drag selection to create event
 let isSelectingSlot=false;
 let selectStartHour=null;
 let selectEndHour=null;

 document.querySelectorAll('.day-slot-content').forEach(slot=>{
  slot.onmousedown=e=>{
   if(e.target.closest('[data-event]')||e.target.closest('.event-resize-handle'))return;
   if(!current||current.role==='viewer')return;
   if(e.button!==0)return; // only left click
   isSelectingSlot=true;
   selectStartHour=parseInt(slot.dataset.slotHour,10);
   selectEndHour=selectStartHour;
   updateSlotSelectionUI();
  };

  slot.onmouseenter=()=>{
   if(!isSelectingSlot)return;
   selectEndHour=parseInt(slot.dataset.slotHour,10);
   updateSlotSelectionUI();
  };

  slot.onclick=e=>{
   if(e.target.closest('[data-event]')||e.target.closest('.event-resize-handle'))return;
   if(isSelectingSlot&&selectStartHour!==selectEndHour)return; // Handled by mouseup
   if(!current||current.role==='viewer')return;
   const h=parseInt(slot.dataset.slotHour,10);
   const startHStr=String(h).padStart(2,'0');
   const endHStr=String(Math.min(23,h+1)).padStart(2,'0');
   openEvent(null,`${selected}T${startHStr}:00`,`${selected}T${endHStr}:00`);
  };
 });

 window.addEventListener('mouseup',e=>{
  if(!isSelectingSlot)return;
  isSelectingSlot=false;
  if(selectStartHour!==null&&selectEndHour!==null){
   const minH=Math.min(selectStartHour,selectEndHour);
   const maxH=Math.max(selectStartHour,selectEndHour);
   const startHStr=String(minH).padStart(2,'0');
   const endHStr=String(Math.min(23,maxH+1)).padStart(2,'0');
   clearSlotSelectionUI();
   if(minH!==maxH){
    openEvent(null,`${selected}T${startHStr}:00`,`${selected}T${endHStr}:00`);
   }
  }
  selectStartHour=null;
  selectEndHour=null;
 }, {once:false});

 function updateSlotSelectionUI(){
  if(selectStartHour===null||selectEndHour===null)return;
  const minH=Math.min(selectStartHour,selectEndHour);
  const maxH=Math.max(selectStartHour,selectEndHour);
  document.querySelectorAll('.day-slot-content').forEach(s=>{
   const h=parseInt(s.dataset.slotHour,10);
   s.classList.toggle('slot-selecting',h>=minH&&h<=maxH);
  });
 }

 function clearSlotSelectionUI(){
  document.querySelectorAll('.day-slot-content').forEach(s=>s.classList.remove('slot-selecting'));
 }

 // Resize handles on day event cards
 document.querySelectorAll('[data-resize-event]').forEach(handle=>{
  handle.onmousedown=e=>{
   e.stopPropagation();
   e.preventDefault();
   if(!current||current.role==='viewer')return;
   const evId=handle.dataset.resizeEvent;
   const evObj=events.find(ev=>ev.id===evId);
   if(!evObj)return;

   resizingEvent=evObj;
   const card=handle.closest('.day-event-card');
   card?.classList.add('resizing');
   const startH=parseInt(evObj.start.slice(11,13),10);
   const startM=evObj.start.slice(14,16);

   let targetEndH=parseInt(evObj.end.slice(11,13),10);

   const onMouseMove=moveEvent=>{
    const elem=document.elementFromPoint(moveEvent.clientX,moveEvent.clientY);
    const slotContent=elem?.closest('.day-slot-content');
    if(slotContent?.dataset?.slotHour){
     const currentHoverH=parseInt(slotContent.dataset.slotHour,10);
     targetEndH=Math.max(startH+1,currentHoverH+1);
     const timeSmall=card?.querySelector('small');
     if(timeSmall){
      timeSmall.textContent=`${evObj.start.slice(11)} ~ ${String(Math.min(23,targetEndH)).padStart(2,'0')}:${startM}`;
     }
    }
   };

   const onMouseUp=async()=>{
    window.removeEventListener('mousemove',onMouseMove);
    window.removeEventListener('mouseup',onMouseUp);
    card?.classList.remove('resizing');
    if(resizingEvent){
     const finalEndH=Math.min(23,Math.max(startH+1,targetEndH));
     const newEndTime=`${String(finalEndH).padStart(2,'0')}:${startM}`;
     const newEndStr=`${evObj.end.slice(0,10)}T${newEndTime}`;
     if(newEndStr!==evObj.end){
      await resizeEventDuration(evObj,newEndStr);
     }
     resizingEvent=null;
    }
   };

   window.addEventListener('mousemove',onMouseMove);
   window.addEventListener('mouseup',onMouseUp);
  };
 });

 // Todo checkbox clicks
 document.querySelectorAll('[data-todo-check]').forEach(cb=>{
  cb.onclick=e=>toggleEventCompleted(cb.dataset.todoCheck, e);
 });

 // Mobile compact reorder buttons
 document.querySelectorAll('[data-reorder-move]').forEach(btn=>{
  const trigger=e=>{
   e.stopPropagation();
   e.preventDefault();
   const evObj=events.find(ev=>ev.id===btn.dataset.reorderEvent);
   if(!evObj)return;
   moveSelectedEventOrder(evObj,btn.dataset.reorderMove==='up'?-1:1);
  };
  btn.onclick=trigger;
  btn.onkeydown=e=>{if(e.key==='Enter'||e.key===' ')trigger(e);};
 });

 // Event selection (1st click selects, 2nd click on selected opens details), drag & drop reorder/move
 document.querySelectorAll('[data-event]').forEach(el=>{
  const evId=el.dataset.event;
  const evObj=events.find(e=>e.id===evId);
  if(!evObj)return;

  el.onclick=e=>{
   if(e.target.closest('[data-todo-check],[data-reorder-move]'))return;
   e.stopPropagation();
   const alreadySelected=selectedEvent?.id===evObj.id;
   setSelectedEvent(evObj);
   if(alreadySelected){
    openEvent(evObj);
   }
  };

  // Drag and drop setup
  el.ondragstart=e=>{
   if(resizingEvent){e.preventDefault();return;}
   if(!canReorderEvent(evObj)){e.preventDefault();return;}
   dragEvent=evObj;
   setSelectedEvent(evObj);
   el.classList.add('dragging');
   e.dataTransfer.effectAllowed='move';
   e.dataTransfer.setData('text/plain',evObj.id);
  };

  el.ondragover=e=>{
   if(!dragEvent)return;
   const ctx=getReorderContext(dragEvent,evObj,el);
   if(!ctx)return;
   e.preventDefault();
   e.stopPropagation();
   e.dataTransfer.dropEffect='move';
   const rect=el.getBoundingClientRect();
   const pos=e.clientY<rect.top+rect.height/2?'before':'after';
   clearReorderDropIndicators();
   document.querySelectorAll('.drag-over').forEach(n=>n.classList.remove('drag-over'));
   el.classList.add(pos==='before'?'reorder-drop-before':'reorder-drop-after');
   el.dataset.reorderPos=pos;
  };

  el.ondragleave=()=>{
   el.classList.remove('reorder-drop-before','reorder-drop-after');
   delete el.dataset.reorderPos;
  };

  el.ondrop=async e=>{
   if(!dragEvent)return;
   const ctx=getReorderContext(dragEvent,evObj,el);
   if(!ctx)return;
   e.preventDefault();
   e.stopPropagation();
   const pos=el.dataset.reorderPos||(e.clientY<el.getBoundingClientRect().top+el.getBoundingClientRect().height/2?'before':'after');
   const dragged=dragEvent;
   dragEvent=null;
   clearReorderDropIndicators();
   document.querySelectorAll('.drag-over').forEach(n=>n.classList.remove('drag-over'));
   const siblingIds=getReorderSiblingIds(ctx.calId,ctx.dateKey,ctx.scope,ctx.slotHour);
   const nextIds=reorderEventIds(siblingIds,dragged.id,evObj.id,pos);
   if(nextIds)await saveEventReorder(ctx.calId,nextIds);
  };

  el.ondragend=()=>{
   el.classList.remove('dragging');
   dragEvent=null;
   clearReorderDropIndicators();
   document.querySelectorAll('.drag-over').forEach(n=>n.classList.remove('drag-over'));
  };
 });

 document.querySelectorAll('[data-drop-date]').forEach(target=>{
  target.ondragover=e=>{
   if(!dragEvent||!current||current.role==='viewer')return;
   e.preventDefault();
   e.dataTransfer.dropEffect='move';
   target.classList.add('drag-over');
  };

  target.ondragleave=()=>target.classList.remove('drag-over');

  target.ondrop=async e=>{
   e.preventDefault();
   target.classList.remove('drag-over');
   const ev=dragEvent;
   if(!ev||!current||current.role==='viewer')return;
   const newDate=target.dataset.dropDate;
   const dropHour=target.dataset.dropHour;
   if(!newDate)return;

   await moveEventDate(ev,newDate,dropHour);
  };
 });
}

async function resizeEventDuration(ev,newEndStr){
 const updatedPayload={
  title:ev.title,
  start:ev.start,
  end:newEndStr,
  color:ev.color,
  all_day:Boolean(ev.all_day),
  category:ev.category||'',
  notes:ev.notes||'',
  version:ev.version
 };
 const targetCalId=ev.calendar_id||current?.id;
 try{
  await api(`/api/calendars/${targetCalId}/events/${ev.id}`,'PUT',withUtcEventPayload(updatedPayload));
  toast(`'${ev.title}' 일정의 시간을 변경했어요.`);
  await loadAllSelectedEvents();
  renderCalendar();
 }catch(err){
  toast(err.message);
  renderCalendar();
 }
}

async function moveEventDate(ev,newDate,dropHour){
 const origStartDate=ev.start.slice(0,10);
 const origStartTime=ev.start.slice(11);
 const origEndDate=ev.end.slice(0,10);
 const origEndTime=ev.end.slice(11);

 let newStartTime=origStartTime;
 let newEndTime=origEndTime;

 if(dropHour!==undefined&&!ev.all_day){
  const [startH,startM]=origStartTime.split(':').map(Number);
  const [endH,endM]=origEndTime.split(':').map(Number);
  const durMinutes=(endH*60+endM)-(startH*60+startM);
  const targetH=parseInt(dropHour,10);
  newStartTime=`${String(targetH).padStart(2,'0')}:${String(startM||0).padStart(2,'0')}`;
  const endMinutes=targetH*60+(startM||0)+(durMinutes>0?durMinutes:60);
  const newEndH=Math.min(23,Math.floor(endMinutes/60));
  const newEndM=endMinutes%60;
  newEndTime=`${String(newEndH).padStart(2,'0')}:${String(newEndM).padStart(2,'0')}`;
  if(newEndTime<=newStartTime){newEndTime='23:59';}
 }

 const dayDiff=Math.round((new Date(`${newDate}T12:00:00`)-new Date(`${origStartDate}T12:00:00`))/(86400000));
 const newEndDateObj=new Date(`${origEndDate}T12:00:00`);
 newEndDateObj.setDate(newEndDateObj.getDate()+dayDiff);
 const newEndDate=dateKey(newEndDateObj);

 const updatedPayload={
  title:ev.title,
  start:`${newDate}T${newStartTime}`,
  end:`${newEndDate}T${newEndTime}`,
  color:ev.color,
  all_day:Boolean(ev.all_day),
  category:ev.category||'',
  notes:ev.notes||'',
  version:ev.version
 };

 const targetCalId=ev.calendar_id||current?.id;
 try{
  await api(`/api/calendars/${targetCalId}/events/${ev.id}`,'PUT',withUtcEventPayload(updatedPayload));
  selected=newDate;
  await loadAllSelectedEvents();
  renderCalendar();
  toast(`일정을 ${newDate}로 이동했어요.`,{action:{label:undoLabel(),onClick:async()=>{
   const fresh=events.find(x=>x.id===ev.id);
   try{
    await api(`/api/calendars/${targetCalId}/events/${ev.id}`,'PUT',withUtcEventPayload({...updatedPayload,start:ev.start,end:ev.end,version:fresh?.version??updatedPayload.version+1}));
    selected=origStartDate;
    await loadAllSelectedEvents();
    renderCalendar();
    toast(tr('이동을 취소했어요.'));
   }catch(err){toast(err.message);}
  }}});
 }catch(err){
  toast(err.message);
 }
}

async function copyAndPasteEvent(targetDate){
 if(!copiedEvent||!current)return;
 const targetCal=defaultCalendar();
 if(!targetCal){toast('편집할 수 있는 캘린더가 없어요.');return;}
 const targetCalId=targetCal.id;

 const origStartDate=copiedEvent.start.slice(0,10);
 const origStartTime=copiedEvent.start.slice(11);
 const origEndDate=copiedEvent.end.slice(0,10);
 const origEndTime=copiedEvent.end.slice(11);

 const dayDiff=Math.round((new Date(`${targetDate}T12:00:00`)-new Date(`${origStartDate}T12:00:00`))/(86400000));
 const newEndDateObj=new Date(`${origEndDate}T12:00:00`);
 newEndDateObj.setDate(newEndDateObj.getDate()+dayDiff);
 const newEndDate=dateKey(newEndDateObj);

 const payload={
  title:copiedEvent.title,
  start:`${targetDate}T${origStartTime}`,
  end:`${newEndDate}T${origEndTime}`,
  color:copiedEvent.color,
  all_day:Boolean(copiedEvent.all_day),
  category:copiedEvent.category||'',
  is_todo:Boolean(copiedEvent.is_todo),
  is_dday:Boolean(copiedEvent.is_dday),
  is_cancelled:Boolean(copiedEvent.is_cancelled),
  completed:Boolean(copiedEvent.completed),
  notes:copiedEvent.notes||'',
  money:copiedEvent.money?{...copiedEvent.money,settled:false}:null
 };

 try{
  await api(`/api/calendars/${targetCalId}/events`,'POST',withUtcEventPayload(payload));
  selectedCalendarIds.add(targetCalId);saveSelectedCalendars();
  selected=targetDate;
  toast(`'${copiedEvent.title}' 일정을 ${targetDate}에 붙여넣었어요.`);
  await loadAllSelectedEvents();
  renderCalendar();
 }catch(err){
  toast(err.message);
 }
}

let deletingEvent=false;
async function deleteEventById(ev){
 if(!ev||deletingEvent)return;
 const cal=calendars.find(c=>c.id===(ev.calendar_id||current?.id))||current;
 if(calendarIsReadOnly(cal)){
  const msg=translateMessage('읽기 전용 캘린더의 일정은 삭제할 수 없어요.');
  if($('#event-dialog').open){const errEl=$('#event-form .form-error');if(errEl){errEl.textContent=msg;errEl.scrollIntoView({block:'nearest'});}}
  else toast(msg);
  return;
 }
 if(!confirm(translateMessage('이 일정을 삭제할까요?')))return;
 const targetCalId=ev.calendar_id||current.id;
 const delBtn=$('#delete-event');
 const errEl=$('#event-form .form-error');
 if(errEl)errEl.textContent='';
 deletingEvent=true;
 if(delBtn)delBtn.disabled=true;
 try{
  // The scope choice only counts while its dialog is open; a closed dialog keeps the last value.
  const deletedSeriesFuture=Boolean(ev.series_id&&$('#event-dialog').open&&$('#event-series-scope')?.value==='future');
  await api(`/api/calendars/${targetCalId}/events/${ev.id}`,'DELETE',{version:ev.version,...(deletedSeriesFuture?{series_scope:'future'}:{})});
  if($('#event-dialog').open)$('#event-dialog').close();
  if(selectedEvent?.id===ev.id)selectedEvent=null;
  if(copiedEvent?.id===ev.id)copiedEvent=null;
  // The reload can take a while; the next deletion must not be ignored meanwhile.
  deletingEvent=false;
  await loadAllSelectedEvents();
  renderCalendar();
  // Undo re-creates the event (a "this and future" series delete can't be restored as one event, so no undo there)
  toast(translateMessage('일정을 삭제했어요.'),deletedSeriesFuture?{}:{action:{label:undoLabel(),onClick:async()=>{
   const restore={title:ev.title,start:ev.start,end:ev.end,color:ev.color,all_day:Boolean(ev.all_day),category:ev.category||'',notes:ev.notes||'',location:ev.location||'',is_todo:Boolean(ev.is_todo),is_dday:Boolean(ev.is_dday),is_cancelled:Boolean(ev.is_cancelled),reminder_enabled:Boolean(ev.reminder_enabled),reminder_minutes:ev.reminder_minutes||10,money:ev.money||null};
   try{
    await api(`/api/calendars/${targetCalId}/events`,'POST',withUtcEventPayload(restore));
    await loadAllSelectedEvents();
    renderCalendar();
    toast(tr('일정을 되살렸어요.'));
   }catch(err){toast(err.message);}
  }}});
 }catch(e){
  deletingEvent=false;
  const msg=e?.message||tr('일정을 삭제하지 못했습니다.');
  toast(msg);
  if($('#event-dialog').open&&errEl){errEl.textContent=msg;errEl.scrollIntoView({block:'nearest'});}
 }finally{
  if(delBtn)delBtn.disabled=false;
 }
}

// Deselect event when clicking empty space outside events and dialogs
document.addEventListener('click',e=>{
 if(!selectedEvent)return;
 if(document.querySelector('dialog[open]'))return;
 if(e.target?.closest?.('[data-event],[data-reorder-move],dialog'))return;
 setSelectedEvent(null);
});

// Keyboard shortcuts: d, w, m, Esc, Enter, Alt+ArrowUp/Down, Delete/Backspace, Cmd+C, Cmd+V
window.addEventListener('keydown',e=>{
 if(document.querySelector('.tt-page[open],.tt-editor[open]'))return;
 if(!$('#settings-page').hidden)return;
 const targetTag=e.target?.tagName;
 if(['INPUT','TEXTAREA','SELECT'].includes(targetTag)||e.target?.isContentEditable)return;

 const key=e.key.toLowerCase();
 const isMetaOrCtrl=e.metaKey||e.ctrlKey;

 if(key==='escape'&&!document.querySelector('dialog[open]')&&selectedEvent){
  e.preventDefault();
  setSelectedEvent(null);
  return;
 }

 if(key==='enter'&&!isMetaOrCtrl&&!e.altKey&&!document.querySelector('dialog[open]')&&selectedEvent){
  e.preventDefault();
  openEvent(selectedEvent);
  return;
 }

 if(e.altKey&&(key==='arrowup'||key==='arrowdown')&&!document.querySelector('dialog[open]')&&selectedEvent){
  e.preventDefault();
  moveSelectedEventOrder(selectedEvent,key==='arrowup'?-1:1);
  return;
 }

 if(key==='delete'||key==='backspace'){
  if(document.querySelector('#event-dialog[open]')&&editing){
   e.preventDefault();
   deleteEventById(editing);
   return;
  }
  if(!document.querySelector('dialog[open]')&&selectedEvent){
   e.preventDefault();
   deleteEventById(selectedEvent);
   return;
  }
 }

 if(document.querySelector('dialog[open]'))return;

 if(!isMetaOrCtrl){
  if(key==='d'){
   e.preventDefault();
   setViewMode('day');
   toast('일간 보기로 전환');
  }else if(key==='w'){
   e.preventDefault();
   setViewMode('week');
   toast('주간 보기로 전환');
  }else if(key==='m'){
   e.preventDefault();
   setViewMode('month');
   toast('월간 보기로 전환');
  }else if(key==='q'){
   const quickInput=$('#quick-add-input');
   if(quickInput){
    e.preventDefault();
    if(mobileCalendar.matches)setQuickAddOpen(true);
    quickInput.focus();
   }
  }
  return;
 }

 if(isMetaOrCtrl&&key==='c'){
  if(selectedEvent){
   e.preventDefault();
   copiedEvent={...selectedEvent};
   toast(`'${copiedEvent.title}' 일정을 복사했어요. 원하는 날짜를 선택하고 Cmd+V 로 붙여넣으세요.`);
  }
 }else if(isMetaOrCtrl&&key==='v'){
  if(copiedEvent){
   e.preventDefault();
   copyAndPasteEvent(selected);
  }
 }
});

function renderPresence(){
 if(!$('#sync-status'))return;
 $('#sync-status').textContent=!current?'캘린더를 만들어 시작하세요':connected?'● 실시간으로 연결됨':'○ 다시 연결하는 중';
 $('#sync-status').className=connected?'online':'';
 $('#session-count').textContent=connected?sessions.length:0;
 $('#presence-list').innerHTML=!connected?'<p class="muted small">연결되면 접속 세션이 표시돼요.</p>':sessions.map(s=>`<div class="presence-person"><span class="avatar">${esc(s.name.slice(0,1))}</span><div><strong>${esc(s.name)}</strong><small>${new Date(s.joined).toLocaleTimeString((locale),{hour:'2-digit',minute:'2-digit'})} 접속${s.is_current?' · 현재 세션':''}</small></div><i class="online-dot"></i>${s.can_end?`<button type="button" class="member-text-action" data-end-session="${esc(s.id)}" data-session-name="${esc(s.name)}" aria-label="${esc(s.name)}님 세션 종료">종료</button>`:''}</div>`).join('');
 const count=connected?sessions.length:0;
 $('#mobile-nav-session-count').textContent=count;
 $('#mobile-session-count').textContent=count;
 $('#mobile-sessions-calendar').textContent=current?.name||'선택한 캘린더가 없어요.';
 $('#mobile-session-status').textContent=!current?'캘린더를 선택하면 접속 세션이 표시돼요.':connected?'실시간으로 연결됨':'다시 연결하는 중 · 접속 정보를 기다리고 있어요.';
 $('#mobile-presence-list').innerHTML=!current?'<p class="muted small">캘린더를 선택해 주세요.</p>':!connected?'<p class="muted small">연결되면 접속 세션이 표시돼요.</p>':sessions.length?sessions.map(s=>`<div class="presence-person"><span class="avatar">${esc(s.name.slice(0,1))}</span><div><strong>${esc(s.name)}</strong><small>${new Date(s.joined).toLocaleTimeString((locale),{hour:'2-digit',minute:'2-digit'})}부터 접속${s.is_current?' · 현재 세션':''}</small></div><span class="online-dot" aria-label="접속 중"></span>${s.can_end?`<button type="button" class="member-text-action" data-end-session="${esc(s.id)}" data-session-name="${esc(s.name)}" aria-label="${esc(s.name)}님 세션 종료">종료</button>`:''}</div>`).join(''):'<p class="muted small">현재 표시할 접속 세션이 없어요.</p>';
 $('#mobile-sessions-trigger').disabled=!current;
}

let timedEventRange={start:'09:00',end:'10:00'};
function updateRepeatPreview(){
 const f=$('#event-form');
 const freq=!editing?f.elements.repeat_frequency.value:'none';
 const repeating=freq!=='none';
 $('#repeat-duration').hidden=!repeating;
 const isMonthlyOrYearly=freq==='monthly'||freq==='yearly';
 if($('#repeat-calendar-type-wrap'))$('#repeat-calendar-type-wrap').hidden=!repeating||!isMonthlyOrYearly;
 const countInput=f.elements.repeat_weeks;
 countInput.disabled=!repeating||f.elements.title.disabled;

 const unitLabel=$('#repeat-duration-unit');
 const descLabel=$('#repeat-description');
 if(freq==='yearly'){
  countInput.max='10';
  if(unitLabel)unitLabel.textContent=locale==='en'?'years':'년';
  if(descLabel)descLabel.textContent=locale==='en'?'Total years including the first event. (Max 10 years)':'첫 일정을 포함한 년 수예요. (최대 10년)';
  if(!countInput.value||Number(countInput.value)>10||Number(countInput.value)<1)countInput.value='5';
 }else if(freq==='monthly'||freq==='monthly_last'){
  countInput.max='36';
  if(unitLabel)unitLabel.textContent=locale==='en'?'months':'개월';
  if(descLabel)descLabel.textContent=locale==='en'?'Total months including the first event. (Max 36 months)':'첫 일정을 포함한 개월 수예요. (최대 36개월)';
  if(!countInput.value||Number(countInput.value)>36||Number(countInput.value)<1)countInput.value='12';
 }else if(freq==='weekdays'){
  countInput.max='60';
  if(unitLabel)unitLabel.textContent=locale==='en'?'weekdays':'일';
  if(descLabel)descLabel.textContent=locale==='en'?'Total weekdays (Mon-Fri) including the first event. (Max 60)':'첫 일정을 포함한 평일(월~금) 횟수예요. (최대 60회)';
  if(!countInput.value||Number(countInput.value)>60||Number(countInput.value)<1)countInput.value='10';
 }else if(freq==='biweekly'){
  countInput.max='52';
  if(unitLabel)unitLabel.textContent=locale==='en'?'times':'회';
  if(descLabel)descLabel.textContent=locale==='en'?'Total biweekly occurrences including the first event. (Max 52)':'격주(2주마다) 반복 횟수예요. (최대 52회)';
  if(!countInput.value||Number(countInput.value)>52||Number(countInput.value)<1)countInput.value='4';
 }else{
  countInput.max='52';
  if(unitLabel)unitLabel.textContent=locale==='en'?'weeks':'주';
  if(descLabel)descLabel.textContent=locale==='en'?'Total weeks including the first event. (Max 52 weeks)':'첫 일정을 포함한 주 수예요. (최대 52주)';
  if(!countInput.value||Number(countInput.value)>52||Number(countInput.value)<1)countInput.value='4';
 }

 const count=Number(countInput.value);
 const submit=f.querySelector('[type=submit]');
 submit.textContent=repeating&&Number.isInteger(count)&&count>=1?`${count}개 일정 만들기`:'일정 저장';
 if(!repeating){$('#repeat-preview').textContent='';return;}

 const calendarType=f.elements.repeat_calendar_type?.value||'solar';
 let start=f.elements.start.value,end=f.elements.end.value;
 if(f.elements.all_day.checked&&start&&end){start+='T00:00';end=shiftDate(end,1)+'T00:00';}
 try{
  const ranges=repeatEventRanges(start,end,{frequency:freq,calendarType,count});
  const first=new Date(`${ranges[0].start.slice(0,10)}T12:00:00`);
  const last=new Date(`${ranges.at(-1).start.slice(0,10)}T12:00:00`);
  const date=d=>d.toLocaleDateString((locale),{year:'numeric',month:'long',day:'numeric'});
  const firstDayStr=ranges[0].start.slice(0,10);
  const lunar=getKoreanLunarDate(firstDayStr);
  let summaryPrefix='';
  if(freq==='weekly'){
   summaryPrefix=`${locale==='en'?'Every':'매주'} ${dayNames[first.getDay()]}`;
  }else if(freq==='weekdays'){
   summaryPrefix=locale==='en'?'Every weekday (Mon-Fri)':'매주 평일 (월~금)';
  }else if(freq==='biweekly'){
   summaryPrefix=`${locale==='en'?'Every 2 weeks on':'격주'} ${dayNames[first.getDay()]}`;
  }else if(freq==='monthly_last'){
   summaryPrefix=locale==='en'?'Last day of every month':'매달 말일';
  }else if(freq==='monthly'){
   if(calendarType==='lunar'&&lunar){
    summaryPrefix=`${locale==='en'?'Every month on Lunar day ':'매달 음력 '}${lunar.day}일`;
   }else{
    summaryPrefix=`${locale==='en'?'Every month on day ':'매달 '}${first.getDate()}일`;
   }
  }else if(freq==='yearly'){
   if(calendarType==='lunar'&&lunar){
    summaryPrefix=`${locale==='en'?'Every year on Lunar ':'매년 음력 '}${lunar.intercalation?'윤 ':''}${lunar.month}월 ${lunar.day}일`;
   }else{
    summaryPrefix=`${locale==='en'?'Every year on ':'매년 '}${first.getMonth()+1}월 ${first.getDate()}일`;
   }
  }
  $('#repeat-preview').textContent=`${summaryPrefix} · ${count} ${locale==='en'?'occurrences':'회'}\n${date(first)} ~ ${date(last)}`;
 }catch{
  $('#repeat-preview').textContent='날짜와 반복 기간을 선택하면 생성할 일정을 보여드려요.';
 }
}
$('#event-form').elements.repeat_frequency.onchange=updateRepeatPreview;
$('#event-form').elements.repeat_weeks.oninput=updateRepeatPreview;
document.querySelectorAll('input[name="repeat_calendar_type"]').forEach(r=>r.onchange=updateRepeatPreview);
function syncEventEnd(){
 const f=$('#event-form'),start=f.elements.start.value,end=f.elements.end.value;
 const adjusted=resolveAdjustedEndDateTime(start,end,f.elements.all_day.checked);
 if(adjusted)f.elements.end.value=adjusted;
 updateRepeatPreview();
}
$('#event-form').elements.start.oninput=syncEventEnd;
$('#event-form').elements.start.onchange=syncEventEnd;
$('#event-form').elements.end.oninput=updateRepeatPreview;
$('#event-form').elements.end.onchange=updateRepeatPreview;
function updateEventDateInputs(allDay,start,end){
 const f=$('#event-form');
 f.elements.start.type=allDay?'date':'datetime-local';
 f.elements.end.type=allDay?'date':'datetime-local';
 f.elements.start.value=start;
 f.elements.end.value=end;
 $('#event-start-label').textContent=allDay?'시작 날짜':'시작 시간';
 $('#event-end-label').textContent=allDay?'종료 날짜':'종료 시간';
 const tzHint=$('#event-timezone-hint');
 if(tzHint){
  tzHint.hidden=Boolean(allDay);
  if(!allDay){
   const effectiveTz=getEffectiveTimeZone();
   tzHint.textContent=`🌐 ${tr('시간대')}: ${formatTimeZoneOptionLabel(effectiveTz)}`;
  }
 }
}
$('#event-form').elements.all_day.onchange=e=>{
 const f=$('#event-form'),start=f.elements.start.value,end=f.elements.end.value;
 if(e.target.checked){
  timedEventRange={start:start.slice(11)||'09:00',end:end.slice(11)||'10:00'};
  const lastDay=end.endsWith('T00:00')&&end.slice(0,10)>start.slice(0,10)?shiftDate(end.slice(0,10),-1):end.slice(0,10);
  updateEventDateInputs(true,start.slice(0,10),lastDay);
 }else{
  updateEventDateInputs(false,start?`${start}T${timedEventRange.start}`:'',end?`${end}T${timedEventRange.end}`:'');
  syncEventEnd();
 }
 updateRepeatPreview();
};
// Event form: essentials first; category/location/color/extra toggles/repeat/memo behind "더보기"
function setEventFormExpanded(expanded){
 const f=$('#event-form'),btn=$('#event-more-toggle');
 if(!f||!btn)return;
 f.dataset.expanded=String(expanded);
 btn.setAttribute('aria-expanded',String(expanded));
 btn.querySelector('.event-more-icon').textContent=expanded?'－':'＋';
 btn.querySelector('.event-more-label').textContent=expanded?tr('간단히 보기'):tr('장소 · 색상 · 반복 · 알림 · 메모 더보기');
}
function eventUsesAdvancedFields(e){
 return Boolean(e&&(e.category||e.location||e.notes||(e.color&&e.color!=='sage')||e.is_todo||e.is_dday||e.is_cancelled||e.reminder_enabled));
}
async function loadEventAssignees(calendarId,assigneeId){
 const request=++assigneeFormRequest;
 const form=$('#event-form');
 const field=form.elements.assignee_id;
 const status=$('#event-assignee-status');
 const retry=$('#event-assignee-retry');
 field.disabled=true;
 status.textContent='';
 retry.hidden=true;
 $('#event-assignee-field').hidden=sandboxMode||!calendarId;
 if(sandboxMode||!calendarId)return;
 if(!assigneeRosters.get(calendarId)?.members)status.textContent=laneCopy.loading;
 const roster=getAssigneeRoster(calendarId);
 await roster.promise;
 if(request!==assigneeFormRequest||form.elements.calendar_id.value!==calendarId)return;
 if(assigneeRosters.get(calendarId)!==roster){
  loadEventAssignees(calendarId,assigneeId);
  return;
 }
 field.replaceChildren(new Option(laneCopy.unassigned,''));
 status.textContent='';
 if(roster.failed){
  status.textContent=laneCopy.loadError;
  retry.hidden=false;
  retry.onclick=()=>{
   assigneeRosters.delete(calendarId);
   loadEventAssignees(calendarId,assigneeId);
  };
  return;
 }
 for(const member of roster.members)field.add(new Option(member.name,member.id));
 field.value=roster.members.some(member=>member.id===assigneeId)?assigneeId:'';
 field.disabled=calendarIsReadOnly(calendars.find(cal=>cal.id===calendarId))||Boolean(editing?.sync_pending);
}

const moneyField=createMoneyField({form:$('#event-form'),root:$('#event-money-field'),locale});
function openEvent(event,defaultStart,defaultEnd,copying=false){
 if(!current)return;
 editing=event&&!copying?{...event}:null;
 const dlg=$('#event-dialog');
 const f=$('#event-form');
 f.reset();
 f.elements.title.value=event?.title||'';
 const start=event?.start||defaultStart||`${selected}T09:00`;
 const end=event?.end||defaultEnd||`${selected}T10:00`;
 const allDay=Boolean(event?.all_day);
 f.elements.all_day.checked=allDay;
 if(f.elements.is_todo)f.elements.is_todo.checked=Boolean(event?.is_todo);
 if(f.elements.is_dday)f.elements.is_dday.checked=Boolean(event?.is_dday);
 if(f.elements.is_cancelled)f.elements.is_cancelled.checked=Boolean(event?.is_cancelled);
 f.elements.reminder_enabled.checked=Boolean(event?.reminder_enabled); f.elements.reminder_minutes.value=String(event?.reminder_minutes||10); f.elements.reminder_minutes.disabled=!f.elements.reminder_enabled.checked;
 timedEventRange={start:allDay?'09:00':start.slice(11),end:allDay?'10:00':end.slice(11)};
 updateEventDateInputs(allDay,allDay?start.slice(0,10):start,allDay?shiftDate(end.slice(0,10),-1):end);
 f.elements.color.value=event?.color||'sage';
 f.elements.category.value=event?.category||'';
 if(f.elements.location)f.elements.location.value=event?.location||'';
 if(typeof renderEventLocationMaps==='function')renderEventLocationMaps(event?.location||'');
 f.elements.notes.value=event?.notes||'';
 moneyField.set(event?.money?{...event.money,settled:!copying&&event.money.settled}:null);

 const calSelect=$('#event-calendar-select');
 const calSelectLabel=$('#event-calendar-select-label');
 const newEventCalendar=isAssigneeView()&&!calendarIsReadOnly(current)?current:defaultCalendar();
 if(calSelect&&calSelectLabel){
  const writable=calendars.filter(c=>!calendarIsReadOnly(c));
  if(writable.length>0){
   calSelect.innerHTML=writable.map(c=>`<option value="${c.id}">${esc(c.name)}${c.role==='owner'?' (나)':''}</option>`).join('');
   const targetId=editing?(editing.calendar_id||current.id):newEventCalendar.id;
   calSelect.value=targetId;
   calSelect.disabled=false;
   calSelectLabel.hidden=false;
  }else{
   calSelectLabel.hidden=true;
  }
 }
 const targetCal=editing?(calendars.find(c=>c.id===editing.calendar_id)||current):newEventCalendar;
 const readonly=calendarIsReadOnly(targetCal)||Boolean(editing?.sync_pending);
 $('#event-sync-status').textContent=editing?.sync_pending?(editing.sync_error||'iCloud에 캘린더 이동을 반영 중입니다. 잠시 후 다시 수정할 수 있어요.'):'';
 [...f.elements].forEach(el=>{if(['INPUT','SELECT','TEXTAREA'].includes(el.tagName))el.disabled=readonly;});
 if(calSelect&&readonly&&editing){calSelect.innerHTML=`<option value="${targetCal.id}">${esc(targetCal.name)}</option>`;calSelectLabel.hidden=false;}
 $('#event-assignee-label').textContent=laneCopy.assignee;
 $('#event-assignee-retry').textContent=laneCopy.retry;
 calSelect.onchange=()=>loadEventAssignees(calSelect.value,null);
 loadEventAssignees(calSelect.value,event?.calendar_id===calSelect.value?event.assignee_id:null);
 f.querySelector('[type=submit]').hidden=readonly;
 $('#event-repeat-options').hidden=Boolean(editing)||readonly;
 if($('#event-series-scope-wrap')){
  $('#event-series-scope-wrap').hidden=!editing?.series_id||readonly;
  if($('#event-series-scope'))$('#event-series-scope').value='single';
 }
 updateRepeatPreview();
 $('#event-heading').textContent=readonly?'일정 보기':editing?'일정 수정':copying?'일정 복사':'새로운 일정';
 $('#copy-event').hidden=!editing||!defaultCalendar();
 $('#delete-event').hidden=!editing||readonly;
 f.querySelector('.form-error').textContent='';
 if(typeof loadEventCollaboration==='function'){
  if(editing&&!sandboxMode&&me?.user)loadEventCollaboration(editing.id).catch(()=>{});
  else if($('#event-collab-section'))$('#event-collab-section').hidden=true;
 }

 if(typeof setEventFormExpanded==='function')setEventFormExpanded(eventUsesAdvancedFields(event)||readonly);
 if($('#event-more-toggle')&&!$('#event-more-toggle').dataset.bound){
  $('#event-more-toggle').dataset.bound='1';
  $('#event-more-toggle').onclick=()=>{
   const next=$('#event-form').dataset.expanded!=='true';
   setEventFormExpanded(next);
  };
 }
 if(typeof rememberEventForm==='function')rememberEventForm();
 renderEventView(editing,targetCal,readonly);
 setEventDialogMode(editing?'view':'edit');
 if(!dlg.open)dlg.showModal();
 dlg.scrollTop=0;
 if(!event&&!readonly)f.elements.title.focus({preventScroll:true});
}

// Existing events open as a summary; the form behind it is already filled in for editing.
function setEventDialogMode(mode){
 const box=$('#event-view');
 if(!box)return;
 $('#event-dialog').dataset.mode=mode;
 box.hidden=mode!=='view';
 if(mode==='view')$('#event-heading').textContent='일정 보기';
}
function eventViewPeriod(e){
 const {startKey,endKey}=getEventRange(e);
 const day=key=>dateLabel(new Date(`${key}T12:00:00`));
 if(e.all_day)return `${day(startKey)}${endKey>startKey?` ~ ${day(endKey)}`:''} · ${tr('하루 종일')}`;
 const endDay=e.end.slice(0,10);
 return `${day(startKey)} ${formatKoreanTime(e.start)} ~ ${endDay>startKey?`${day(endDay)} `:''}${formatKoreanTime(e.end)}`;
}
function renderEventView(e,cal,readonly){
 const box=$('#event-view');
 if(!box||!e)return;
 const urls=buildMapUrls(e.location||'');
 const reminder=e.reminder_enabled?$(`#event-reminder-minutes option[value="${Number(e.reminder_minutes)}"]`)?.textContent:'';
 const state=[e.is_todo?tr(e.completed?'할 일 · 완료':'할 일 · 미완료'):'',e.is_dday?'D-Day':'',e.is_cancelled?tr('취소된 일정'):''].filter(Boolean).join(' · ');
 const row=(label,html)=>html?`<div><dt>${tr(label)}</dt><dd>${html}</dd></div>`:'';
 const maps=urls?`<span class="event-view-maps">${[['네이버지도',urls.naver],['카카오맵',urls.kakao],['구글지도',urls.google]].map(([name,url])=>`<a class="event-map-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${tr(name)} ↗</a>`).join('')}</span>`:'';
 box.innerHTML=`<h2 class="event-view-title ${e.is_cancelled?'is-cancelled':''}"><span class="event-view-dot ${esc(e.color||'sage')}" aria-hidden="true"></span><span>${esc(e.title)}</span></h2>
  <p class="event-view-period">${esc(eventViewPeriod(e))}</p>
  ${e.sync_pending?`<p class="muted small">${esc($('#event-sync-status').textContent)}</p>`:''}
  <dl>${row('일정 상태',esc(state))}${row('캘린더 이름',esc(cal?.name||''))}${row('담당자','<span id="event-view-assignee"></span>')}${row('카테고리',esc(e.category||''))}${row('장소',e.location?`${esc(e.location)}${maps}`:'')}${row(moneyCopyFor(locale).label,e.money?`<span class="event-view-money"><strong>${signedWon(e.money.kind==='income'?e.money.amount:-e.money.amount,locale)}</strong> · ${moneyState(e.money,locale)}</span>${readonly?'':` <button type="button" class="text-button" id="event-money-settle">${settleLabel(e.money,locale)}</button>`}`:'')}${row('알림 시점',esc(reminder||''))}${row('메모',e.notes?`<span class="event-view-notes">${esc(e.notes)}</span>`:'')}</dl>
  <div class="dialog-actions"><button type="button" class="secondary" id="event-view-copy" ${$('#copy-event').hidden?'hidden':''}>${tr('일정 복사')}</button>${readonly?'':`<button type="button" class="primary" id="event-view-edit">${tr('일정 수정')}</button>`}</div>`;
 $('#event-view-copy').onclick=()=>$('#copy-event').click();
 if($('#event-money-settle'))$('#event-money-settle').onclick=()=>toggleMoneySettled(e);
 if(!readonly)$('#event-view-edit').onclick=()=>{
  setEventDialogMode('edit');
  $('#event-heading').textContent='일정 수정';
  $('#event-dialog').scrollTop=0;
  $('#event-form').elements.title.focus({preventScroll:true});
 };
 const assigneeRow=$('#event-view-assignee').closest('div');
 assigneeRow.hidden=true;
 if(!e.assignee_id||sandboxMode)return;
 const roster=getAssigneeRoster(e.calendar_id||current.id);
 roster.promise.then(()=>{
  const name=roster.members?.find(member=>member.id===e.assignee_id)?.name;
  if(!name||editing?.id!==e.id||!assigneeRow.isConnected)return;
  $('#event-view-assignee').textContent=name;assigneeRow.hidden=false;
 });
}
async function toggleMoneySettled(ev){
 const button=$('#event-money-settle');
 button.disabled=true;
 try{
  await api(`/api/calendars/${ev.calendar_id||current.id}/events/${ev.id}`,'PUT',withUtcEventPayload({title:ev.title,start:ev.start,end:ev.end,color:ev.color,all_day:Boolean(ev.all_day),category:ev.category||'',notes:ev.notes||'',version:ev.version,money:{...ev.money,settled:!ev.money.settled}}));
  toast(moneyCopyFor(locale).saved);
 }catch(error){toast(error.message);}
 await loadAllSelectedEvents();
 renderCalendar();refreshOpenEventView();
 if(button.isConnected)button.disabled=false;
}
// Someone else may change or delete the event while its summary is open.
function refreshOpenEventView(){
 const dlg=$('#event-dialog');
 if(!dlg.open||dlg.dataset.mode!=='view'||!editing)return;
 const latest=events.find(item=>item.id===editing.id);
 if(!latest){dlg.close();toast(tr('이 일정이 삭제됐어요.'));return;}
 if(JSON.stringify(latest)===JSON.stringify(editing))return;
 const comment=$('#event-comment-input').value,top=dlg.scrollTop;
 openEvent(latest);
 $('#event-comment-input').value=comment;dlg.scrollTop=top;
}

$('#event-dialog').addEventListener('click',e=>{
 if(e.target!==e.currentTarget)return;
 const rect=e.currentTarget.getBoundingClientRect();
 const isInDialog=rect.top<=e.clientY&&e.clientY<=rect.bottom&&rect.left<=e.clientX&&e.clientX<=rect.right;
 if(!isInDialog)closeEventDialog();
});

// Closing the event dialog without saving asks first when something was entered.
let savedEventForm='',eventAssigneeTouched=false;
function eventFormState(){
 // The assignee list loads after the dialog opens, so its changes are tracked by the user's own input instead.
 return JSON.stringify([...new FormData($('#event-form'))].filter(([name])=>name!=='assignee_id'));
}
function rememberEventForm(){
 savedEventForm=eventFormState();eventAssigneeTouched=false;
 $('#event-comment-input').value='';
}
function eventFormIsDirty(){
 return eventAssigneeTouched||Boolean($('#event-comment-input').value.trim())||eventFormState()!==savedEventForm;
}
function confirmEventDiscard(){
 return $('#event-form').dataset.saving==='true'||!eventFormIsDirty()||confirm(translateMessage('저장하지 않은 내용이 사라져요. 그래도 닫을까요?'));
}
function closeEventDialog(){
 if(confirmEventDiscard())$('#event-dialog').close();
}
$('#event-form').elements.assignee_id.addEventListener('change',()=>{eventAssigneeTouched=true;});
$('#event-dialog').addEventListener('keydown',e=>{
 // Browsers close on a repeated Escape without a cancelable event, so handle the key itself.
 if(e.key!=='Escape'||e.isComposing||e.defaultPrevented)return;
 e.preventDefault();e.stopPropagation();closeEventDialog();
});
$('#event-dialog').addEventListener('cancel',e=>{
 if(e.target===e.currentTarget&&!confirmEventDiscard())e.preventDefault();
});

$('#event-form').onsubmit=async e=>{
 e.preventDefault();
 const f=e.currentTarget;
 if(f.dataset.saving==='true')return;
 const b=Object.fromEntries(new FormData(f));
 if(b.assignee_id==='')b.assignee_id=null;
 const isRepeating=!editing&&b.repeat_frequency&&b.repeat_frequency!=='none';
 if(isRepeating){
  b.repeat_count=Number(b.repeat_weeks);
  b.repeat_weeks=b.repeat_frequency==='weekly'?b.repeat_count:1;
  b.repeat_calendar_type=f.elements.repeat_calendar_type?.value||'solar';
 }else{
  delete b.repeat_frequency;
  delete b.repeat_calendar_type;
  delete b.repeat_count;
  delete b.repeat_weeks;
 }
 b.all_day=f.elements.all_day.checked;
 b.is_todo=Boolean(f.elements.is_todo?.checked);
 b.is_dday=Boolean(f.elements.is_dday?.checked);
 b.is_cancelled=Boolean(f.elements.is_cancelled?.checked);
 b.reminder_enabled=Boolean(f.elements.reminder_enabled?.checked); b.reminder_minutes=Number(f.elements.reminder_minutes.value||10);
 if(b.reminder_enabled&&'Notification' in window&&Notification.permission==='default'){try{await Notification.requestPermission();}catch{}}
 if(b.reminder_enabled&&'Notification' in window&&Notification.permission==='denied')toast('브라우저 설정에서 알림 권한을 허용해 주세요.');
 if(b.reminder_enabled&&!window.MoaAndroidBridge&&!window.MoaMacBridge&&'serviceWorker' in navigator&&'PushManager' in window&&Notification.permission!=='denied'){
  getPushSubscription().then(sub=>{if(!sub)subscribeToPush().catch(()=>{});}).catch(()=>{});
 }
 if(b.all_day){
  if(!b.start||!b.end||b.end<b.start){f.querySelector('.form-error').textContent='종료 날짜는 시작 날짜와 같거나 이후여야 해요.';return;}
  b.start_date=b.start;
  b.end_date=shiftDate(b.end,1);
  b.start=`${b.start_date}T00:00`;
  b.end=`${b.end_date}T00:00`;
 }
 for(const name of ['money_kind','money_amount','money_settled'])delete b[name];
 try{b.money=moneyField.read();}catch(err){f.querySelector('.form-error').textContent=err.message;return;}
 if(editing)b.version=editing.version;
 const targetCalId=$('#event-calendar-select')?.value||defaultCalendar()?.id;
 if(!targetCalId){f.querySelector('.form-error').textContent='편집할 수 있는 캘린더가 없어요.';return;}
 const sourceCalId=editing?(editing.calendar_id||current.id):targetCalId;
 b.calendar_id=targetCalId;
 let requestBody;
 try{requestBody=withUtcEventPayload(b);}catch(err){f.querySelector('.form-error').textContent=tr(err.message||'날짜와 시간을 확인해 주세요.');return;}
 const submit=f.querySelector('[type=submit]');
 const submitText=submit.textContent;
 f.dataset.saving='true';submit.disabled=true;submit.textContent='저장 중…';
 try{
  const result=await api(`/api/calendars/${sourceCalId}/events${editing?`/${editing.id}`:''}`,editing?'PUT':'POST',requestBody);
  $('#event-dialog').close();
  selectedCalendarIds.add(targetCalId);saveSelectedCalendars();
  if(!editing&&!sandboxMode){
   try{
    if(localStorage.getItem('moa_first_event_tracked')!=='1'){
     localStorage.setItem('moa_first_event_tracked','1');
     trackFunnel('first_event_created',{source:'event_dialog'});
    }
   }catch{}
  }
  toast(result.syncPending?'일정을 이동했어요. iCloud 반영은 자동으로 다시 시도합니다.':result.moved?'일정의 캘린더를 변경했어요.':result.created>1?`${result.created}개의 반복 일정을 만들었어요.`:'일정을 저장했어요.');
  await loadAllSelectedEvents();
  renderCalendar();
 }catch(e){f.querySelector('.form-error').textContent=e.message;}
 finally{f.dataset.saving='false';submit.disabled=false;submit.textContent=submitText;}
};

$('#copy-event').onclick=e=>{e.stopPropagation();if(editing&&confirmEventDiscard()){const source={...editing};$('#event-dialog').close();openEvent(source,null,null,true);}};

$('#delete-event').onclick=()=>{
 if(editing)deleteEventById(editing);
};

// Workspace settings: list, members, roles and invite links.
const WORKSPACE_ROLE_LABELS={admin:'관리자',member:'멤버',guest:'게스트'};
let workspaces=[],selectedWorkspaceId='';
const workspaceRoleOptions=selected=>Object.entries(WORKSPACE_ROLE_LABELS).map(([value,label])=>`<option value="${value}" ${value===selected?'selected':''}>${esc(tr(label))}</option>`).join('');
async function loadWorkspaceSettings(){
 const detail=$('#workspace-detail');
 const createTz=$('#workspace-create-timezone');
 if(createTz)createTz.innerHTML=buildTimeZoneOptionsHtml(getEffectiveTimeZone());
 try{workspaces=await api('/api/workspaces');}
 catch(e){detail.innerHTML=`<p class="form-error">${esc(e.message)}</p>`;return;}
 if(!workspaces.some(w=>w.id===selectedWorkspaceId))selectedWorkspaceId=(workspaces.find(w=>w.kind==='team')||workspaces[0])?.id||'';
 $('#workspace-select').innerHTML=workspaces.map(w=>`<option value="${esc(w.id)}" ${w.id===selectedWorkspaceId?'selected':''}>${esc(w.kind==='personal'?tr('개인 워크스페이스'):w.name)}</option>`).join('');
 await renderWorkspaceDetail();
}
async function renderWorkspaceDetail(){
 const detail=$('#workspace-detail');
 if(!selectedWorkspaceId){detail.innerHTML='';return;}
 let data;
 try{data=await api(`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}`);}
 catch(e){detail.innerHTML=`<p class="form-error">${esc(e.message)}</p>`;return;}
 const {workspace,role,members,invites,logo}=data;
 const isAdmin=role==='admin'&&workspace.kind==='team';
 const canEditTz=role==='admin';
 const wsTz=workspace.timezone||DEFAULT_TIMEZONE;
 const timezoneBlock=canEditTz
  ?`<form id="workspace-timezone-form" class="workspace-timezone-form"><label>${esc(tr('워크스페이스 시간대'))}<select id="workspace-timezone-select" aria-label="${esc(tr('워크스페이스 시간대'))}">${buildTimeZoneOptionsHtml(wsTz)}</select></label><button type="submit" class="secondary">${esc(tr('저장'))}</button></form>`
  :`<p class="workspace-timezone-readonly">${esc(tr('워크스페이스 시간대'))}: <strong>${esc(formatTimeZoneOptionLabel(wsTz))}</strong></p>`;
 const logoPreview=logo?.kind==='upload'?`<img src="/api/workspaces/${encodeURIComponent(workspace.id)}/logo?v=${esc(logo.version)}" alt="" width="48" height="48">`:logo?.kind==='url'?`<small class="workspace-logo-url">${esc(logo.url)}</small>`:`<small>${esc(tr('로고 없음'))}</small>`;
 const logoBlock=isAdmin?`<h3>${esc(tr('공유 페이지 로고'))}</h3><p class="settings-card-description">${esc(tr('고객용 공유 링크 페이지에 워크스페이스 이름과 함께 보여요. PNG, JPEG, WebP, GIF · 256KB 이하.'))}</p>
  <div class="workspace-logo"><span class="workspace-logo-preview">${logoPreview}</span>
  <form id="workspace-logo-form" class="workspace-logo-form"><label class="workspace-logo-file">${esc(tr('로고 이미지 올리기'))}<input type="file" id="workspace-logo-file" accept="image/png,image/jpeg,image/webp,image/gif"></label>
  <label>${esc(tr('또는 로고 이미지 주소'))}<input type="url" id="workspace-logo-url" inputmode="url" placeholder="https://" maxlength="500" value="${logo?.kind==='url'?esc(logo.url):''}"></label>
  <div class="workspace-logo-actions"><button type="submit" class="secondary">${esc(tr('로고 주소 저장'))}</button>${logo?`<button type="button" class="text-button danger" data-workspace-logo-remove>${esc(tr('로고 삭제'))}</button>`:''}</div></form></div>`:'';
 const summary=workspaces.find(w=>w.id===workspace.id);
 const adminCount=members.filter(m=>m.role==='admin').length;
 const memberRows=members.map(m=>{
  const self=m.id===me.user.id;
  const roleCell=isAdmin?`<select data-workspace-role="${esc(m.id)}" aria-label="${esc(tr('역할 변경'))}">${workspaceRoleOptions(m.role)}</select>`:`<span class="workspace-role-pill">${esc(tr(WORKSPACE_ROLE_LABELS[m.role]))}</span>`;
  const action=workspace.kind!=='team'||(self&&m.role==='admin'&&adminCount<=1)?'':self?`<button type="button" class="secondary" data-workspace-leave>${esc(tr('나가기'))}</button>`:isAdmin?`<button type="button" class="secondary" data-workspace-remove="${esc(m.id)}">${esc(tr('내보내기'))}</button>`:'';
  return `<li class="workspace-member"><span class="avatar">${esc(m.name.slice(0,1))}</span><strong>${esc(m.name)}${self?` <small>${esc(tr('(나)'))}</small>`:''}</strong>${roleCell}${action}</li>`;
 }).join('');
 const inviteRows=invites.map(i=>`<li class="workspace-invite"><span class="workspace-role-pill">${esc(tr(WORKSPACE_ROLE_LABELS[i.role]))}</span><small>${esc(tr('만료'))} ${esc(new Date(Number(i.expires)).toLocaleDateString(locale==='en'?'en-US':locale==='ja'?'ja-JP':'ko-KR'))}</small><button type="button" class="secondary" data-workspace-revoke="${esc(i.id)}">${esc(tr('초대 취소'))}</button></li>`).join('');
 detail.innerHTML=`${workspace.kind==='personal'?`<p class="settings-card-description">${esc(tr('개인 워크스페이스에는 내가 만든 캘린더가 들어 있어요. 팀과 함께 쓰려면 새 팀 워크스페이스를 만드세요.'))}</p>`:''}
  ${isAdmin?`<form id="workspace-rename-form" class="workspace-rename"><label>${esc(tr('워크스페이스 이름'))}<input id="workspace-rename-input" maxlength="80" required value="${esc(workspace.name)}"></label><button type="submit" class="secondary">${esc(tr('저장'))}</button></form>`:''}
  ${timezoneBlock}
  <p class="settings-card-description">${esc(tr('내 역할'))}: ${esc(tr(WORKSPACE_ROLE_LABELS[role]))} · ${esc(tr('워크스페이스 캘린더'))} ${summary?.calendar_count??0}</p>
  <h3>${esc(tr('워크스페이스 멤버'))}</h3><ul class="workspace-member-list">${memberRows}</ul>
  ${logoBlock}
  ${isAdmin?`<h3>${esc(tr('멤버 초대'))}</h3><p class="settings-card-description">${esc(tr('게스트는 공유받은 캘린더만 볼 수 있고 워크스페이스에 캘린더를 만들 수 없어요.'))}</p><div class="workspace-invite-row"><select id="workspace-invite-role" aria-label="${esc(tr('초대할 역할'))}">${workspaceRoleOptions('member')}</select><button type="button" class="primary" id="workspace-invite-btn">${esc(tr('초대 링크 만들기'))}</button></div><input id="workspace-invite-url" readonly hidden aria-label="${esc(tr('초대 링크'))}">${inviteRows?`<ul class="workspace-invite-list">${inviteRows}</ul>`:''}`:''}
  <p id="workspace-error" class="form-error" role="alert"></p>`;
}
async function workspaceAction(work,message){
 try{await work();if(message)toast(tr(message));await loadWorkspaceSettings();}
 catch(e){const el=$('#workspace-error');if(el)el.textContent=e.message;else toast(e.message);}
}
$('#workspace-select').onchange=e=>{selectedWorkspaceId=e.target.value;renderWorkspaceDetail();};
$('#workspace-create-form').onsubmit=async e=>{
 e.preventDefault();
 $('#workspace-create-error').textContent='';
 try{
  const created=await api('/api/workspaces','POST',{name:$('#workspace-name-input').value,timezone:$('#workspace-create-timezone')?.value||undefined});
  selectedWorkspaceId=created.id;e.target.reset();toast(tr('워크스페이스를 만들었어요.'));await loadWorkspaceSettings();
 }catch(err){$('#workspace-create-error').textContent=err.message;}
};
const LOGO_TYPES=['image/png','image/jpeg','image/webp','image/gif'];
$('#workspace-detail').addEventListener('submit',e=>{
 if(e.target.id==='workspace-logo-form'){
  e.preventDefault();
  const url=$('#workspace-logo-url').value.trim();
  if(!/^https:\/\//i.test(url)){$('#workspace-error').textContent=tr('로고 주소는 https://로 시작하는 500자 이하 주소여야 해요.');return;}
  workspaceAction(()=>api(`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}/logo`,'PUT',{url}),'로고를 저장했어요.');
  return;
 }
 if(e.target.id==='workspace-timezone-form'){
  e.preventDefault();
  const timezone=$('#workspace-timezone-select').value;
  workspaceAction(async()=>{
   await api(`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}`,'PATCH',{timezone});
   calendars=await api('/api/calendars');
   if(current)current=calendars.find(c=>c.id===current.id)||current;
   try{localStorage.setItem('moa_cached_calendars',JSON.stringify(calendars));}catch{}
   reprojectLoadedEvents();
   renderCalendar();
  },'워크스페이스 시간대를 저장했어요.');
  return;
 }
 if(e.target.id!=='workspace-rename-form')return;
 e.preventDefault();
 workspaceAction(()=>api(`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}`,'PATCH',{name:$('#workspace-rename-input').value}),'워크스페이스 이름을 저장했어요.');
});
$('#user-timezone-select')?.addEventListener('change',async e=>{
 if(!me?.user||sandboxMode)return;
 const nextTz=e.target.value||null;
 try{
  const result=await api('/api/me','PATCH',{timezone:nextTz});
  me.user={...me.user,timezone:result.user?.timezone??null};
  try{localStorage.setItem('moa_cached_me',JSON.stringify(me));}catch{}
  updateUserTimezoneSettingsUI();
  reprojectLoadedEvents();
  renderCalendar();
  toast(tr('시간대를 저장했어요.'));
 }catch(err){
  updateUserTimezoneSettingsUI();
  toast(err.message);
 }
});
$('#workspace-detail').addEventListener('change',e=>{
 if(e.target.id==='workspace-logo-file'){
  const file=e.target.files?.[0];
  if(!file)return;
  if(!LOGO_TYPES.includes(file.type)){$('#workspace-error').textContent=tr('로고는 PNG, JPEG, WebP 또는 GIF 이미지만 올릴 수 있어요.');e.target.value='';return;}
  if(file.size>256*1024){$('#workspace-error').textContent=tr('로고 이미지는 256KB 이하로 올려 주세요.');e.target.value='';return;}
  const reader=new FileReader();
  reader.onload=()=>workspaceAction(()=>api(`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}/logo`,'PUT',{data_url:reader.result}),'로고를 저장했어요.');
  reader.onerror=()=>{$('#workspace-error').textContent=tr('로고 이미지를 선택해 주세요.');};
  reader.readAsDataURL(file);
  return;
 }
 const select=e.target.closest('[data-workspace-role]');
 if(!select)return;
 workspaceAction(()=>api(`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}/members/${encodeURIComponent(select.dataset.workspaceRole)}`,'PATCH',{role:select.value}),'역할을 변경했어요.');
});
$('#workspace-detail').addEventListener('click',async e=>{
 const base=`/api/workspaces/${encodeURIComponent(selectedWorkspaceId)}`;
 const remove=e.target.closest('[data-workspace-remove]');
 if(remove){if(!confirm(tr('이 멤버를 워크스페이스에서 내보낼까요? 워크스페이스 캘린더의 참여도 함께 해제됩니다.')))return;workspaceAction(()=>api(`${base}/members/${encodeURIComponent(remove.dataset.workspaceRemove)}`,'DELETE'),'멤버를 내보냈어요.');return;}
 if(e.target.closest('[data-workspace-leave]')){if(!confirm(tr('이 워크스페이스에서 나갈까요? 워크스페이스 캘린더의 참여도 함께 해제됩니다.')))return;workspaceAction(async()=>{await api(`${base}/members/${encodeURIComponent(me.user.id)}`,'DELETE');selectedWorkspaceId='';calendars=await api('/api/calendars');},'워크스페이스에서 나갔어요.');return;}
 if(e.target.closest('[data-workspace-logo-remove]')){if(!confirm(tr('워크스페이스 로고를 삭제할까요?')))return;workspaceAction(()=>api(`${base}/logo`,'DELETE'),'로고를 삭제했어요.');return;}
 const revoke=e.target.closest('[data-workspace-revoke]');
 if(revoke){workspaceAction(()=>api(`${base}/invites/${encodeURIComponent(revoke.dataset.workspaceRevoke)}`,'DELETE'),'초대를 취소했어요.');return;}
 if(e.target.closest('#workspace-invite-btn')){
  try{
   const invite=await api(`${base}/invites`,'POST',{role:$('#workspace-invite-role').value});
   await renderWorkspaceDetail();
   const input=$('#workspace-invite-url');input.hidden=false;input.value=invite.url;input.select();
   try{await navigator.clipboard.writeText(invite.url);toast(tr('초대 링크를 복사했어요.'));}catch{toast(tr('초대 링크를 만들었어요.'));}
  }catch(err){$('#workspace-error').textContent=err.message;}
 }
});
async function refreshCreateWorkspaceOptions(){
 const wrap=$('#create-workspace-wrap');
 try{workspaces=await api('/api/workspaces');}catch{wrap.hidden=true;return;}
 const choices=workspaces.filter(w=>w.kind==='personal'||w.role!=='guest');
 wrap.hidden=!choices.some(w=>w.kind==='team');
 $('#create-workspace-select').innerHTML=choices.map(w=>`<option value="${w.kind==='personal'?'':esc(w.id)}">${esc(w.kind==='personal'?tr('개인 워크스페이스'):w.name)}</option>`).join('');
}
new MutationObserver(()=>{if($('#create-dialog').open&&!sandboxMode)refreshCreateWorkspaceOptions();}).observe($('#create-dialog'),{attributes:true,attributeFilter:['open']});
$('#create-form').onsubmit=async e=>{
 e.preventDefault();
 const fd=new FormData(e.currentTarget);
 const name=fd.get('name'),slug=fd.get('slug');
 try{
  const workspaceId=$('#create-workspace-wrap').hidden?'':fd.get('workspace_id');
  const c=await api('/api/calendars','POST',{name,...(slug?{slug}:{}),...(workspaceId?{workspace_id:workspaceId}:{})});
  $('#create-dialog').close();
  e.target.reset();
  calendars=await api('/api/calendars');
  await selectCalendar(c.slug||c.id);
 }catch(e){$('#create-form .form-error').textContent=e.message;}
};

if($('#copy-calendar-url'))$('#copy-calendar-url').onclick=async()=>{
 try{await navigator.clipboard.writeText($('#calendar-url').value);toast('캘린더 주소를 복사했어요.');}
 catch{$('#calendar-url').select();toast('주소를 복사해 주세요.');}
};
$('#native-share-calendar')?.addEventListener('click',()=>{
 const url=$('#calendar-url')?.value;
 shareLink({title:`${current?.name||'모아 캘린더'} · 모아 캘린더`,text:'함께 보는 공유 캘린더 주소예요.',url,fallbackInput:$('#calendar-url'),copiedToast:'캘린더 주소를 복사했어요.'});
});

window.onpopstate=()=>{
 if(isSettingsRoute()){restoreSettingsRoute();return;}
 closeSettingsPage();
 const slug=location.pathname.replace(/^\/+/, '').split('/')[0];
 const match=calendars.find(c=>c.slug===slug||c.id===slug);
 if(match && current?.id!==match.id)selectCalendar(match.id,false);
 restoreCalendarView();
};

// Share dialog: calendar invites (administrator only) and customer share links
// (owners, editors and, for team calendars, workspace admins).
let shareDialogCalendar=null;
function openShareDialog(cal=current,{linksOnly=false}={}){
 if(!cal)return;
 shareDialogCalendar=cal;
 $('#share-invite-section').hidden=linksOnly||cal!==current||cal.role!=='owner';
 $('#invite-result').hidden=true;
 $('#share-dialog').querySelectorAll('.form-error').forEach(el=>{el.textContent='';});
 if($('#calendar-url'))$('#calendar-url').value=new URL(calendarPageUrl(cal),location.origin).href;
 syncNativeShareButtons();
 const canLinks=Boolean(cal.can_share_links);
 $('#customer-links-section').hidden=!canLinks;
 closeCustomerLinkForm();
 if(canLinks)loadCustomerLinks();
 $('#share-dialog').showModal();
}
let customerLinks={links:[],assignees:[],calendarId:null},editingCustomerLink=null;
const customerLinkDate=()=>new Intl.DateTimeFormat(locale==='en'?'en-US':locale==='ja'?'ja-JP':'ko-KR',{year:'numeric',month:'short',day:'numeric'});
const customerLinksBase=()=>`/api/calendars/${encodeURIComponent(customerLinks.calendarId)}/share-links`;
async function loadCustomerLinks(){
 const calendarId=shareDialogCalendar?.id;
 if(!calendarId)return;
 const list=$('#customer-link-list');
 if(customerLinks.calendarId!==calendarId)list.innerHTML=`<li class="customer-link-empty">${esc(tr('불러오는 중…'))}</li>`;
 try{
  const data=await api(`/api/calendars/${encodeURIComponent(calendarId)}/share-links`);
  if(shareDialogCalendar?.id!==calendarId)return;
  customerLinks={...data,calendarId};
  renderCustomerLinks();
 }catch(e){list.innerHTML='';$('#customer-link-error').textContent=e.message;}
}
function customerLinkSummary(link){
 const parts=[];
 if(link.filter_mode==='assignees'){
  const names=link.assignee_ids.map(id=>customerLinks.assignees.find(a=>a.id===id)?.name).filter(Boolean);
  parts.push(names.length?`${laneCopy.assignee}: ${names.join(', ')}`:tr('선택한 담당자의 일정만'));
 }else parts.push(tr('모든 일정 보여주기'));
 parts.push(link.show_details?tr('장소와 메모도 함께'):tr('시간과 제목만'));
 if(link.range_start||link.range_end){
  const f=customerLinkDate();
  parts.push(`${link.range_start?f.format(new Date(`${link.range_start}T12:00`)):'…'} ~ ${link.range_end?f.format(new Date(`${link.range_end}T12:00`)):'…'}`);
 }
 return parts.join(' · ');
}
function renderCustomerLinks(){
 const list=$('#customer-link-list');
 const {links}=customerLinks;
 if(!links.length){list.innerHTML=`<li class="customer-link-empty">${esc(tr('아직 만든 고객용 링크가 없어요.'))}</li>`;return;}
 const statusLabel={active:tr('사용 중'),expired:tr('만료됨'),revoked:tr('중단됨')};
 list.innerHTML=links.map(link=>`<li class="customer-link" data-status="${esc(link.status)}">
  <div class="customer-link-main"><strong>${esc(link.label)}</strong><span class="customer-link-status" data-status="${esc(link.status)}">${esc(statusLabel[link.status]||link.status)}</span></div>
  <p class="customer-link-meta">${esc(customerLinkSummary(link))}</p>
  <p class="customer-link-meta">${esc(tr('조회수'))} ${Number(link.view_count)||0}${link.expires_at?` · ${esc(tr('만료'))} ${esc(customerLinkDate().format(new Date(link.expires_at)))}`:''}</p>
  <div class="customer-link-actions">${link.status!=='revoked'
   ?`<button type="button" class="secondary" data-link-copy="${esc(link.id)}">${esc(tr('링크 복사'))}</button><button type="button" class="secondary" data-link-edit="${esc(link.id)}">${esc(tr('수정'))}</button><button type="button" class="text-button danger" data-link-revoke="${esc(link.id)}">${esc(tr('링크 중단'))}</button>`
   :`<button type="button" class="text-button danger" data-link-delete="${esc(link.id)}">${esc(tr('목록에서 삭제'))}</button>`}</div>
 </li>`).join('');
}
const toLocalInputValue=iso=>utcToZonedLocal(iso,getEffectiveTimeZone());
function syncCustomerLinkFilter(){
 const assignees=$('#customer-link-form').querySelector('[name="customer-link-filter"]:checked')?.value==='assignees';
 $('#customer-link-assignees').hidden=!assignees;
}
function openCustomerLinkForm(link=null){
 editingCustomerLink=link;
 const form=$('#customer-link-form');
 $('#customer-link-form-title').textContent=link?tr('고객용 링크 수정'):tr('새 고객용 링크');
 $('#customer-link-label').value=link?.label||'';
 form.querySelector(`[name="customer-link-filter"][value="${link?.filter_mode==='assignees'?'assignees':'all'}"]`).checked=true;
 form.querySelector(`[name="customer-link-details"][value="${link?.show_details?'details':'basic'}"]`).checked=true;
 $('#customer-link-from').value=link?.range_start||'';
 $('#customer-link-to').value=link?.range_end||'';
 const expires=link?.expires_at?toLocalInputValue(link.expires_at):'';
 $('#customer-link-expires').value=expires;
 $('#customer-link-expires').dataset.initial=expires;
 const chosen=new Set(link?.assignee_ids||[]);
 $('#customer-link-assignees').innerHTML=customerLinks.assignees.map(a=>`<label class="choice"><input type="checkbox" value="${esc(a.id)}" ${chosen.has(a.id)?'checked':''}> ${esc(a.name)}</label>`).join('');
 syncCustomerLinkFilter();
 $('#customer-link-form-error').textContent='';
 $('#customer-link-error').textContent='';
 form.hidden=false;
 $('#customer-link-new').hidden=true;
 $('#customer-link-label').focus();
}
function closeCustomerLinkForm(){
 editingCustomerLink=null;
 $('#customer-link-form').hidden=true;
 $('#customer-link-new').hidden=false;
}
async function copyCustomerLink(url,message='링크를 복사했어요.'){
 try{await navigator.clipboard.writeText(url);toast(tr(message));}
 catch{window.prompt(tr('링크를 선택했어요. 직접 복사해 주세요.'),url);}
}
$('#customer-link-new').onclick=()=>openCustomerLinkForm();
$('#open-customer-links-btn').onclick=()=>{if(managedCalendar)openShareDialog(managedCalendar,{linksOnly:true});};
$('#customer-link-cancel').onclick=()=>closeCustomerLinkForm();
$('#customer-link-form').addEventListener('change',e=>{if(e.target.name==='customer-link-filter')syncCustomerLinkFilter();});
$('#customer-link-form').onsubmit=async e=>{
 e.preventDefault();
 const form=e.currentTarget,errorEl=$('#customer-link-form-error');
 errorEl.textContent='';
 const filter=form.querySelector('[name="customer-link-filter"]:checked').value;
 const payload={
  label:$('#customer-link-label').value.trim(),
  filter_mode:filter,
  assignee_ids:filter==='assignees'?[...$('#customer-link-assignees').querySelectorAll('input:checked')].map(i=>i.value):[],
  show_details:form.querySelector('[name="customer-link-details"]:checked').value==='details',
  range_start:$('#customer-link-from').value||null,
  range_end:$('#customer-link-to').value||null
 };
 if(!payload.label){errorEl.textContent=tr('링크 이름은 1~80자로 입력해 주세요.');return;}
 if(filter==='assignees'&&!payload.assignee_ids.length){errorEl.textContent=tr('담당자를 한 명 이상 선택해 주세요.');return;}
 if(payload.range_start&&payload.range_end&&payload.range_end<payload.range_start){errorEl.textContent=tr('날짜 범위를 확인해 주세요.');return;}
 const expiresInput=$('#customer-link-expires');
 if(!editingCustomerLink||expiresInput.value!==expiresInput.dataset.initial)payload.expires_at=expiresInput.value?zonedLocalToUtc(expiresInput.value,getEffectiveTimeZone()).toISOString():null;
 const editing=editingCustomerLink;
 const submit=form.querySelector('[type="submit"]');
 submit.disabled=true;
 try{
  const saved=editing?await api(`${customerLinksBase()}/${encodeURIComponent(editing.id)}`,'PATCH',payload):await api(customerLinksBase(),'POST',payload);
  closeCustomerLinkForm();
  await loadCustomerLinks();
  if(editing)toast(tr('링크를 저장했어요.'));
  else await copyCustomerLink(saved.url,'링크를 만들고 복사했어요.');
 }catch(err){errorEl.textContent=err.message;}
 finally{submit.disabled=false;}
};
$('#customer-link-list').addEventListener('click',async e=>{
 const find=id=>customerLinks.links.find(l=>l.id===id);
 const copy=e.target.closest('[data-link-copy]');
 if(copy){const link=find(copy.dataset.linkCopy);if(link)copyCustomerLink(link.url);return;}
 const edit=e.target.closest('[data-link-edit]');
 if(edit){const link=find(edit.dataset.linkEdit);if(link)openCustomerLinkForm(link);return;}
 const revoke=e.target.closest('[data-link-revoke]'),remove=e.target.closest('[data-link-delete]');
 if(!revoke&&!remove)return;
 if(!confirm(tr(revoke?'이 링크를 중단할까요? 링크를 가진 사람은 더 이상 일정을 볼 수 없어요.':'이 링크를 목록에서 삭제할까요?')))return;
 try{
  if(revoke)await api(`${customerLinksBase()}/${encodeURIComponent(revoke.dataset.linkRevoke)}/revoke`,'POST',{});
  else await api(`${customerLinksBase()}/${encodeURIComponent(remove.dataset.linkDelete)}`,'DELETE',{});
  closeCustomerLinkForm();
  await loadCustomerLinks();
  toast(tr(revoke?'링크를 중단했어요.':'링크를 삭제했어요.'));
 }catch(err){$('#customer-link-error').textContent=err.message;}
});

$('#make-invite').onclick=async()=>{
 try{
  const result=await api(`/api/calendars/${current.id}/invites`,'POST',{role:$('#invite-role').value});
  $('#invite-url').value=result.url;
  $('#invite-result').hidden=false;
  syncNativeShareButtons();
  trackFunnel('invite_created',{source:'share_dialog'});
 }catch(e){$('#share-dialog .form-error').textContent=e.message;}
};

$('#copy-invite').onclick=async()=>{
 try{await navigator.clipboard.writeText($('#invite-url').value);toast('초대 링크를 복사했어요.');}
 catch{$('#invite-url').select();toast('링크를 선택했어요. 직접 복사해 주세요.');}
};
$('#native-share-invite')?.addEventListener('click',()=>{
 const url=$('#invite-url')?.value;
 shareLink({title:`'${current?.name||'공유 캘린더'}' 초대 · 모아 캘린더`,text:'링크를 눌러 캘린더에 바로 참여해 보세요!',url,fallbackInput:$('#invite-url'),copiedToast:'초대 링크를 복사했어요.'});
});

$('#revoke-invites').onclick=async()=>{
 if(!confirm('기존 초대 링크를 모두 만료시킬까요? 이미 참여한 멤버는 유지됩니다.'))return;
 try{
  await api(`/api/calendars/${current.id}/invites`,'DELETE',{});
  $('#invite-result').hidden=true;
  toast('기존 초대 링크를 만료시켰어요.');
 }catch(e){$('#share-dialog .form-error').textContent=e.message;}
};

document.querySelectorAll('.close').forEach(b=>b.onclick=()=>{const dialog=b.closest('dialog');if(dialog.id==='event-dialog')closeEventDialog();else dialog.close();});

function openFeedbackDialog(){
 const dialog=$('#feedback-dialog');
 const form=$('#feedback-form');
 if(!dialog||!form)return;
 form.reset();
 const errEl=$('#feedback-error');
 if(errEl)errEl.textContent='';
 const msgInput=$('#feedback-message');
 const contactInput=$('#feedback-contact');
 if(msgInput)msgInput.removeAttribute('aria-invalid');
 if(contactInput)contactInput.removeAttribute('aria-invalid');
 const countEl=$('#feedback-char-count');
 if(countEl)countEl.textContent='0 / 1,900';
 dialog.showModal();
}

(function initFeedbackDialog(){
 const dialog=$('#feedback-dialog');
 const form=$('#feedback-form');
 if(!dialog||!form)return;
 const msgInput=$('#feedback-message');
 const contactInput=$('#feedback-contact');
 const errEl=$('#feedback-error');
 const countEl=$('#feedback-char-count');
 const submitBtn=$('#feedback-submit-btn');

 // Light-dismiss fallback for browsers without native closedby="any" (e.g. Safari)
 if(!('closedBy' in HTMLDialogElement.prototype)){
  const isOutside=(e,el)=>{
   const r=el.getBoundingClientRect();
   return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom;
  };
  let pressedOutside=false;
  dialog.addEventListener('pointerdown',e=>{pressedOutside=isOutside(e,dialog);});
  dialog.addEventListener('pointerup',e=>{if(pressedOutside&&isOutside(e,dialog))dialog.close();});
 }

 const updateCount=()=>{
  if(countEl&&msgInput)countEl.textContent=`${msgInput.value.length.toLocaleString()} / 1,900`;
 };

 const validateMessage=()=>{
  if(!msgInput)return true;
  const val=msgInput.value.trim();
  if(!val){
   msgInput.setAttribute('aria-invalid','true');
   return false;
  }
  msgInput.removeAttribute('aria-invalid');
  return true;
 };

 const validateContact=()=>{
  if(!contactInput)return true;
  const val=contactInput.value.trim();
  if(val&&!contactInput.checkValidity()){
   contactInput.setAttribute('aria-invalid','true');
   return false;
  }
  contactInput.removeAttribute('aria-invalid');
  return true;
 };

 if(msgInput){
  msgInput.addEventListener('input',()=>{
   updateCount();
   if(msgInput.value.trim()){
    msgInput.removeAttribute('aria-invalid');
    if(errEl)errEl.textContent='';
   }
  });
  msgInput.addEventListener('blur',()=>{
   if(msgInput.value.length>0)validateMessage();
  });
 }

 if(contactInput){
  contactInput.addEventListener('input',()=>{
   if(!contactInput.value.trim()||contactInput.checkValidity()){
    contactInput.removeAttribute('aria-invalid');
    if(errEl)errEl.textContent='';
   }
  });
  contactInput.addEventListener('blur',()=>{
   if(contactInput.value.trim())validateContact();
  });
 }

 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(errEl)errEl.textContent='';
  const msgOk=validateMessage();
  if(!msgOk){
   if(errEl)errEl.textContent=translateMessage('피드백 내용을 입력해 주세요.');
   msgInput?.focus();
   return;
  }
  const contactOk=validateContact();
  if(!contactOk){
   if(errEl)errEl.textContent=translateMessage('올바른 이메일 주소를 입력해 주세요.');
   contactInput?.focus();
   return;
  }
  const category=form.elements.category?.value||'feature';
  const message=msgInput.value.trim();
  const contact=contactInput?contactInput.value.trim():'';
  const client=window.MoaAndroidBridge?'android':window.MoaMacBridge?'macos':'web';
  if(submitBtn)submitBtn.disabled=true;
  try{
   await api('/api/feedback','POST',{
    category,
    message,
    contact,
    page:location.pathname,
    client
   });
   dialog.close();
   form.reset();
   updateCount();
   toast('소중한 의견을 보내주셔서 감사해요!');
  }catch(err){
   if(errEl)errEl.textContent=err.message||translateMessage('피드백을 접수하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }finally{
   if(submitBtn)submitBtn.disabled=false;
  }
 });
})();

let managedCalendar=null, calendarDetailsRequest=0, calendarDetailsReady=false;
async function refreshCalendarMetadata(){
 calendars=await api('/api/calendars');
 const updated=calendars.find(c=>c.id===current?.id);
 if(updated){
  current=updated;
  const title=$('.topbar h1');if(title){title.textContent=getCalendarTitle();title.title=getCalendarTitle();}
  if($('#share'))$('#share').disabled=!(current.role==='owner'||current.can_share_links);
  renderCalendar();
 }
 renderCalendarListUI();
}
function openCalendarDetails(ident,updateUrl=true){
 managedCalendar=calendars.find(c=>c.id===ident||c.slug===ident);
 if(!managedCalendar)return;
 calendarDetailsReady=false;
 $('#calendar-settings-form').hidden=true;
 $('#calendar-details-members').innerHTML='';
 $('#calendar-details-invites-section').hidden=true;
 if($('#details-invite-result'))$('#details-invite-result').hidden=true;
 if($('#details-invite-url'))$('#details-invite-url').value='';
 $('#calendar-details-error').textContent='';
 $('#calendar-member-count').textContent='0';
 $('#calendar-details-status').textContent='캘린더 정보를 불러오는 중…';
 $('#view-managed-calendar').disabled=false;
 $('#calendar-delete-section').hidden=true;
 openSettingsPage('calendar',updateUrl,ident);
 loadCalendarDetails(true);
}
$('#calendar-management-list')?.addEventListener('click',async e=>{
 const orderButton=e.target.closest('[data-calendar-order]');
 if(orderButton){
  const index=calendars.findIndex(c=>c.id===orderButton.dataset.calendarOrder),target=index+Number(orderButton.dataset.orderStep);
  if(index<0||target<0||target>=calendars.length)return;
  const ids=calendars.map(c=>c.id);[ids[index],ids[target]]=[ids[target],ids[index]];
  document.querySelectorAll('[data-calendar-order]').forEach(b=>b.disabled=true);
  try{await api('/api/calendars/order','PUT',{calendarIds:ids});await refreshCalendarMetadata();loadSettingsCalendars();toast('캘린더 순서를 저장했어요.');}
  catch(error){toast(error.message);loadSettingsCalendars();}
  return;
 }

 const button=e.target.closest('[data-management-calendar]');
 if(!button)return;
 
 openCalendarDetails(button.dataset.managementCalendar);
});
$('#external-calendar-management-list')?.addEventListener('click',async e=>{
 const button=e.target.closest('[data-unlink-external-calendar]');
 if(!button||button.disabled)return;
 const name=button.dataset.externalCalendarName||'외부 캘린더';
 if(!confirm('"'+name+'" 연동을 해제할까요? 이미 가져온 캘린더와 일정은 유지됩니다.'))return;
 button.disabled=true;
 try{
  await api('/api/me/external-calendars/'+button.dataset.unlinkExternalCalendar,'DELETE',{});
  calendars=await api('/api/calendars');
  renderCalendarListUI();
  const result=await api('/api/me/calendar-connections');
  renderCalendarManagementLists(result.connections||[]);
  await loadCalendarIntegrations();
  toast('외부 캘린더 연동을 해제했어요. 가져온 캘린더와 일정은 유지됩니다.');
 }catch(error){$('#calendar-management-error').textContent=error.message;button.disabled=false;}
});
async function loadCalendarDetails(initialize=false){
 if(!managedCalendar||!isSettingsPanel('calendar'))return;
 const id=managedCalendar.id, request=++calendarDetailsRequest;
 try{
  const data=await api(`/api/calendars/${id}/details`);
  if(request!==calendarDetailsRequest||managedCalendar?.id!==id||!isSettingsPanel('calendar'))return;
  managedCalendar={...managedCalendar,...data.calendar,role:data.role};
  const owner=data.role==='owner', form=$('#calendar-settings-form');
  const isGoogle=Boolean(data.calendar?.is_google||data.calendar?.name?.includes('Google')||data.calendar?.name?.includes('구글'));
  const isICloud=Boolean(data.calendar?.is_icloud||data.calendar?.name?.includes('iCloud')||data.calendar?.name?.includes('아이클라우드'));
  if(isGoogle)managedCalendar.is_google=true;
  if(isICloud)managedCalendar.is_icloud=true;
  if(initialize||!calendarDetailsReady){
   form.elements.name.value=data.calendar.name;
   form.elements.name.disabled=!owner;
   $('#calendar-settings-colors').innerHTML=EVENT_COLORS.map(color=>`<label class="calendar-color-option" title="${calendarColorNames[color]}"><input type="radio" class="sr-only" name="color" value="${color}" aria-label="${calendarColorNames[color]}" ${color===data.calendar.color?'checked':''} ${owner?'':'disabled'}><span class="calendar-color-swatch ${color}" aria-hidden="true"></span></label>`).join('');
   $('#save-calendar-settings').hidden=!owner;
  }
  form.elements.name.disabled=!owner;
  form.querySelectorAll('[name=color]').forEach(input=>input.disabled=!owner);
  $('#save-calendar-settings').hidden=!owner;
  $('#calendar-delete-section').hidden=!owner;
  calendarDetailsReady=true;form.hidden=false;
  $('#calendar-details-status').textContent=owner
   ?(isGoogle
     ?(locale==='en'?'Google Calendar linked · You can change the name, color or delete this calendar.':'Google 캘린더 연동 · 이름과 색상을 변경하거나 삭제할 수 있어요.')
     :isICloud
     ?(locale==='en'?'iCloud Calendar linked · You can change the name, color or delete this calendar.':'iCloud 캘린더 연동 · 이름과 색상을 변경하거나 삭제할 수 있어요.')
     :(locale==='en'?'Calendar Administrator · You can change the name and color.':'캘린더 관리자 · 이름과 색상을 변경할 수 있어요.'))
   :`${data.role==='editor'?(locale==='en'?'Participating with edit access':'편집 권한으로 참여 중'):(locale==='en'?'Participating with view-only access':'보기 권한으로 참여 중')}`;
  $('#calendar-member-count').textContent=data.members.length;
  const transferNote=$('#calendar-transfer-note');
  if(transferNote){transferNote.hidden=!(owner&&data.calendar.in_team_workspace&&data.members.some(person=>person.role!=='owner'&&person.can_own===false));}
  $('#calendar-details-members').innerHTML=data.members.map(person=>`<div class="calendar-person-row"><span class="avatar">${esc(person.name.slice(0,1))}</span><div class="calendar-person-info"><strong>${esc(person.name)}${person.id===me.user.id?' <small>(나)</small>':''}</strong><span>${{owner:'관리자',editor:'일정 편집 가능',viewer:'일정 보기만'}[person.role]}${person.sessions?` · 접속 중 (${person.sessions}개 세션)`:''}</span></div>${owner&&person.role!=='owner'?`${person.can_own===false?`<small class="muted small admin-transfer-hint" title="${person.workspace_role==='guest'?'게스트는 캘린더 관리자가 될 수 없어요. 워크스페이스 관리자에게 멤버로 바꿔 달라고 요청해 주세요.':'관리자로 지정하려면 먼저 워크스페이스에 멤버로 초대해 주세요.'}">${person.workspace_role==='guest'?'워크스페이스 게스트':'워크스페이스 밖'}</small>`:`<button type="button" class="admin-transfer-action" data-transfer-member="${esc(person.id)}" data-person-name="${esc(person.name)}" aria-label="${esc(person.name)}님 관리자 지정">관리자 지정</button>`}<button type="button" class="member-text-action" data-remove-member="${esc(person.id)}" data-person-name="${esc(person.name)}" aria-label="${esc(person.name)}님 내보내기">내보내기</button>`:''}</div>`).join('');
  $('#calendar-details-invites-section').hidden=!owner;
  if(typeof loadCalendarIcalFeedUI==='function')loadCalendarIcalFeedUI(id,owner).catch(()=>{});
  const linksEntry=$('#calendar-customer-links-entry');
  if(linksEntry)linksEntry.hidden=!(managedCalendar?.can_share_links&&!sandboxMode);
  $('#calendar-details-invites').innerHTML=data.invites.length?data.invites.map((invite,i)=>{
   const roleText=invite.role==='editor'?(locale==='en'?'Can edit events':'일정 편집 가능'):(locale==='en'?'View only':'일정 보기만');
   const expDate=new Date(Number(invite.expires)).toLocaleDateString(locale);
   const signups=Array.isArray(invite.signups)?invite.signups:[];
   const signupListHtml=signups.length>0
    ?`<div class="invite-signups-list">${signups.map(s=>{
       const d=new Date(s.joined_at);
       const timeStr=d.toLocaleDateString(locale,{month:'numeric',day:'numeric'})+' '+String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
       return `<span class="invite-signup-pill" title="${esc(s.name)} (${timeStr})"><span class="signup-name">${esc(s.name)}</span><span class="signup-time">${timeStr}</span></span>`;
      }).join('')}</div>`
    :`<span class="muted small">${locale==='en'?'No members have joined with this link yet.':'아직 이 링크로 가입한 사람이 없어요.'}</span>`;
   return `<div class="calendar-invite-card"><div class="calendar-invite-header"><div class="calendar-person-info"><strong>${locale==='en'?'Invite Link':'초대 링크'} ${i+1}</strong><span>${roleText} · ${expDate} ${locale==='en'?'expires':'만료'}</span></div><div class="calendar-invite-actions">${invite.url?`<button type="button" class="member-text-action invite-copy-action" data-copy-invite-url="${esc(invite.url)}" aria-label="${locale==='en'?'Copy Invite Link':'초대 링크'} ${i+1} ${locale==='en'?'copy':'복사'}">${locale==='en'?'Copy link':'링크 복사'}</button>`:''}<button type="button" class="member-text-action" data-cancel-invite="${esc(invite.id)}" aria-label="${locale==='en'?'Cancel Invite Link':'초대 링크'} ${i+1} ${locale==='en'?'cancel':'취소'}">${locale==='en'?'Cancel':'취소'}</button></div></div><div class="calendar-invite-signups-box"><div class="calendar-invite-signups-title">${locale==='en'?'Joined members':'가입한 사람'} (${signups.length}${locale==='en'?'':'명'})</div>${signupListHtml}</div></div>`;
  }).join(''):`<p class="muted small">${locale==='en'?'No active invite links. Create a new one above.':'현재 유효한 초대 링크가 없어요. 위에서 새 초대 링크를 만들어 보세요.'}</p>`;
 }catch(error){
  if(request===calendarDetailsRequest&&managedCalendar?.id===id)$('#calendar-details-error').textContent=error.message;
 }
}
$('#calendar-settings-form').onsubmit=async e=>{
 e.preventDefault();if(!managedCalendar||managedCalendar.role!=='owner')return;
 const id=managedCalendar.id, form=e.currentTarget, submit=$('#save-calendar-settings');
 submit.disabled=true;$('#calendar-details-error').textContent='';
 try{
  await api(`/api/calendars/${id}/settings`,'PUT',{name:form.elements.name.value,color:form.elements.color.value});
  await refreshCalendarMetadata();await loadCalendarDetails(true);toast('캘린더 이름과 색상을 저장했어요.');
 }catch(error){$('#calendar-details-error').textContent=error.message;}
 finally{submit.disabled=false;}
};
$('[data-settings-mount="calendar-details-dialog"]').addEventListener('click',async e=>{
 const copyBtn=e.target.closest('[data-copy-invite-url]');
 if(copyBtn){
  const url=copyBtn.dataset.copyInviteUrl;
  if(url){
   try{
    await navigator.clipboard.writeText(url);
    toast(locale==='en'?'Copied invite link.':'초대 링크를 복사했어요.');
   }catch{
    prompt(locale==='en'?'Copy invite link:':'초대 링크를 복사해 주세요:',url);
   }
  }
  return;
 }
 const button=e.target.closest('[data-remove-member],[data-cancel-invite],[data-transfer-member]');
 if(!button||button.disabled||managedCalendar?.role!=='owner')return;
 const removing=Boolean(button.dataset.removeMember), transfer=Boolean(button.dataset.transferMember), id=managedCalendar.id;
 if(!confirm(transfer?`${button.dataset.personName}님에게 캘린더 관리자를 넘길까요? 나는 일정 편집 권한으로 바뀝니다.`:removing?`${button.dataset.personName}님을 내보낼까요? 현재 접속도 종료됩니다.`:'이 초대 링크를 취소할까요?'))return;
 button.disabled=true;$('#calendar-details-error').textContent='';
 try{
  await api(transfer?`/api/calendars/${id}/administrator`:removing?`/api/calendars/${id}/members`:`/api/calendars/${id}/invites/${button.dataset.cancelInvite}`,transfer?'PUT':'DELETE',transfer?{user_id:button.dataset.transferMember}:removing?{user_id:button.dataset.removeMember}:{});
  if(transfer)await refreshCalendarMetadata();
  await loadCalendarDetails(transfer);toast(transfer?'관리자로 지정했어요.':removing?'참여자를 내보냈어요.':'초대를 취소했어요.');
 }catch(error){$('#calendar-details-error').textContent=error.message;button.disabled=false;}
});
$('#details-make-invite-btn')?.addEventListener('click',async()=>{
 if(!managedCalendar||managedCalendar.role!=='owner')return;
 const btn=$('#details-make-invite-btn');
 btn.disabled=true;$('#calendar-details-error').textContent='';
 try{
  const role=$('#details-invite-role')?.value||'editor';
  const result=await api(`/api/calendars/${managedCalendar.id}/invites`,'POST',{role});
  if($('#details-invite-url'))$('#details-invite-url').value=result.url;
  if($('#details-invite-result'))$('#details-invite-result').hidden=false;
  syncNativeShareButtons();
  trackFunnel('invite_created',{source:'calendar_details'});
  try{
   await navigator.clipboard.writeText(result.url);
   toast(locale==='en'?'Created invite link and copied to clipboard.':'초대 링크를 만들고 클립보드에 복사했어요.');
  }catch{
   toast(locale==='en'?'Created invite link. Please copy and share.':'초대 링크를 만들었어요. 복사해 공유해 주세요.');
  }
  await loadCalendarDetails();
 }catch(error){
  $('#calendar-details-error').textContent=error.message;
 }finally{
  btn.disabled=false;
 }
});
$('#details-copy-invite-btn')?.addEventListener('click',async()=>{
 const url=$('#details-invite-url')?.value;
 if(!url)return;
 try{
  await navigator.clipboard.writeText(url);
  toast(locale==='en'?'Copied invite link.':'초대 링크를 복사했어요.');
 }catch{
  $('#details-invite-url')?.select();
  toast(locale==='en'?'Link selected. Please copy manually.':'링크를 선택했어요. 직접 복사해 주세요.');
 }
});
$('#details-share-invite-btn')?.addEventListener('click',()=>{
 const url=$('#details-invite-url')?.value;
 shareLink({title:`'${managedCalendar?.name||'공유 캘린더'}' 초대 · 모아 캘린더`,text:'링크를 눌러 캘린더에 바로 참여해 보세요!',url,fallbackInput:$('#details-invite-url'),copiedToast:'초대 링크를 복사했어요.'});
});
$('#view-managed-calendar').onclick=()=>{
 if(!managedCalendar)return;
 const id=managedCalendar.id;selectCalendar(id);
};
$('#delete-calendar-btn').onclick=async()=>{
 if(!managedCalendar||managedCalendar.role!=='owner')return;
 const id=managedCalendar.id;
 const name=managedCalendar.name||'캘린더';
 const isGoogle=Boolean(managedCalendar.is_google||name.includes('Google')||name.includes('구글'));
 const isICloud=Boolean(managedCalendar.is_icloud||name.includes('iCloud')||name.includes('아이클라우드'));
 const msg=isGoogle
  ?(locale==='en'
    ?`Delete "${name}"? All imported events and members in this calendar will be permanently deleted.\n(Events in your original Google Calendar will not be affected.)`
    :`"${name}" 캘린더를 삭제할까요? 구글에서 가져온 모든 일정과 참여자 정보가 영구적으로 삭제됩니다.\n(구글 원본 캘린더의 일정은 삭제되지 않습니다.)`)
  :isICloud
  ?(locale==='en'
    ?`Delete "${name}"? All synced events and members in this calendar will be permanently deleted.\n(Events in your original Apple iCloud Calendar will not be affected.)`
    :`"${name}" 캘린더를 삭제할까요? 동기화된 모든 일정과 참여 정보가 삭제됩니다.\n(Apple iCloud 원본 캘린더의 일정은 삭제되지 않습니다.)`)
  :(locale==='en'
    ?`Delete "${name}"? All events and members in this calendar will be permanently deleted and cannot be recovered.`
    :`"${name}" 캘린더를 삭제할까요? 등록된 모든 일정과 참여 정보가 영구적으로 삭제되며 복구할 수 없습니다.`);
 if(!confirm(msg))return;
 const submit=$('#delete-calendar-btn');
 submit.disabled=true;$('#calendar-details-error').textContent='';
 deletingCalendarId=id;
 try{
  await api(`/api/calendars/${id}`,'DELETE',{});
  calendarStreams.get(id)?.close();calendarStreams.delete(id);
  selectedCalendarIds.delete(id);
  calendars=await api('/api/calendars');
  if(current?.id===id)current=calendars.find(c=>selectedCalendarIds.has(c.id))||calendars[0]||null;
  managedCalendar=null;
  saveSelectedCalendars();
  history.replaceState({settings:'calendars'},'','/settings/calendars');
  if(current)await selectCalendar(current.slug||current.id,false);
  else{
   sessionStorage.removeItem('calendar');events=[];sessions=[];dateNotes.clear();if(typeof monthNotes!=='undefined'&&monthNotes.clear)monthNotes.clear();
   renderShell();renderCalendar();syncCalendarStreams();
  }
  openSettingsPage('calendars',false);
  toast(translateMessage('캘린더를 삭제했어요.'));
 }catch(error){$('#calendar-details-error').textContent=error.message;}
 finally{deletingCalendarId=null;submit.disabled=false;}
};
function openGoogleImportDialog(){openSettingsPage('google');}
function prepareGoogleImport(){
 $('#google-import-error').textContent='';
 $('#google-import-share').checked=false;
 renderGoogleImportAuthorization();

}
$('#btn-import-google').onclick=async()=>{
 const btn=$('#btn-import-google');
 const prevText=btn.textContent;
 btn.disabled=true;btn.textContent='새 캘린더를 만들고 가져오는 중…';
 $('#google-import-error').textContent='';
 try{
  if(!me.user.hasGoogleCalendar)throw new Error('구글 캘린더 권한을 먼저 연결해 주세요.');
  if(!$('#google-import-share').checked)throw new Error('가져온 일정의 공유 안내를 확인해 주세요.');
  const calendarName=$('#google-import-calendar-name').value.trim();
  if(!calendarName)throw new Error('새 캘린더 이름을 입력해 주세요.');
  const range=$('#google-import-range')?.value||'3';
  const res=await api('/api/google-calendar/import','POST',{calendarName,range,shareAcknowledged:true});
  
  calendars=await api('/api/calendars');
  selectedCalendarIds=new Set([res.id]);saveSelectedCalendars();
  await selectCalendar(res.id);
  toast(locale==='en'?`Imported ${res.imported} events into ${res.calendarName}.`:`${res.calendarName} 캘린더에 ${res.imported}개의 일정을 가져왔어요.`);
 }catch(e){
  $('#google-import-error').textContent=e.message;
  try{me=await api('/api/me');renderGoogleImportAuthorization();}catch{}
 }finally{
  btn.disabled=!me?.user?.hasGoogleCalendar;btn.textContent=prevText;
 }
};

let currentICloudConnection=null;

function switchIntegrationTab(tabName){
 document.querySelectorAll('[data-provider-tab]').forEach(tab=>{
  const active=tab.dataset.providerTab===tabName;
  tab.classList.toggle('active',active);
  tab.setAttribute('aria-selected',String(active));
 });
 $('#icloud-integration-panel').hidden=(tabName!=='icloud');
 $('#google-integration-panel').hidden=(tabName!=='google');
}

document.querySelectorAll('[data-provider-tab]').forEach(tab=>{
 tab.onclick=()=>{
  if(tab.classList.contains('disabled')||tab.getAttribute('aria-disabled')==='true')return;
  switchIntegrationTab(tab.dataset.providerTab);
 };
});

function openCalendarIntegrationsDialog(initialTab='icloud'){
 openSettingsPage(initialTab==='google'?'google':'icloud');
}

async function refreshICloudCalendars(){
 const knownIds=new Set(calendars.map(cal=>cal.id));
 calendars=await api('/api/calendars');
 let changed=false;
 for(const cal of calendars){
  if(!knownIds.has(cal.id)){selectedCalendarIds.add(cal.id);changed=true;}
 }
 if(changed)saveSelectedCalendars();
}

async function loadCalendarIntegrations(){
 try{
  const res=await api('/api/me/calendar-connections');
  const minutes=Number(res.syncIntervalMinutes)||15;
  $('#settings-sync-interval').textContent=locale==='en'?`iCloud syncs automatically every ${minutes} minutes. Use Sync Now whenever you need.`:`iCloud는 ${minutes}분마다 자동 동기화됩니다. 필요할 때 ‘지금 동기화’를 사용할 수 있어요.`;
  const icloudConn=res.connections?.find(c=>c.provider==='icloud');
  currentICloudConnection=icloudConn||null;
  renderICloudView(icloudConn);
  renderGoogleTabView();
 }catch(err){
  $('#icloud-connect-error').textContent=err.message;
 }
}

function renderICloudView(conn){
 const form=$('#icloud-connect-form');
 const view=$('#icloud-connected-view');
 if(!conn){
  form.hidden=false;
  view.hidden=true;
  $('#icloud-email-input').value='';
  $('#icloud-password-input').value='';
  return;
 }
 form.hidden=true;
 view.hidden=false;
 $('#icloud-connected-email').textContent=conn.accountEmail;
 const statusBadge=$('#icloud-connection-status-badge');
 if(conn.connectionStatus==='connected'){
  statusBadge.className='status-badge connected';
  statusBadge.textContent=locale==='en'?'Connected':'연결됨';
 }else if(conn.connectionStatus==='invalid_credentials'){
  statusBadge.className='status-badge danger';
  statusBadge.textContent=locale==='en'?'Auth Error (Check App Password)':'인증 실패 (앱 암호 확인)';
 }else{
  statusBadge.className='status-badge danger';
  statusBadge.textContent=locale==='en'?'Error':'오류';
 }

 const lastSync=conn.lastSyncAt
  ?new Date(conn.lastSyncAt).toLocaleString(locale)
  :(locale==='en'?'Never synced':'동기화 기록 없음');
 $('#icloud-last-sync-time').textContent=(locale==='en'?'Last sync: ':'마지막 동기화: ')+lastSync;

 const syncMsg=$('#icloud-sync-status-msg');
 if(conn.lastSyncError){
  syncMsg.textContent=conn.lastSyncError;
  syncMsg.hidden=false;
 }else{
  syncMsg.textContent='';
  syncMsg.hidden=true;
 }

 const cals=conn.calendars||[];
 $('#icloud-calendar-count').textContent=String(cals.length);
 const list=$('#icloud-calendars-list');
 if(cals.length===0){
  list.innerHTML=`<p class="muted small">${locale==='en'?'No iCloud calendars found.':'연결된 iCloud 캘린더가 없어요.'}</p>`;
  return;
 }
 list.innerHTML=cals.map(cal=>{
  const color=cal.color||'sage';
  const isEnabled=cal.isEnabled;
  const isReadOnly=cal.isReadOnly;
  const syncDirection=cal.syncDirection||'read_only';
  return `<div class="icloud-cal-item ${isEnabled?'enabled':''}" data-ext-id="${cal.id}">
   <label class="icloud-cal-info">
    <input type="checkbox" data-action="toggle-cal" data-ext-id="${cal.id}" ${isEnabled?'checked':''} aria-label="${esc(cal.displayName)} 동기화 활성화">
    <span class="dot calendar-color-dot ${color}" aria-hidden="true"></span>
    <strong class="icloud-cal-title">${esc(cal.displayName)}</strong>
    ${isReadOnly?`<span class="read-only-badge">${locale==='en'?'Read-only':'읽기 전용'}</span>`:''}
   </label>
   <div class="icloud-cal-controls">
    <select class="sync-direction-select" data-action="select-direction" data-ext-id="${cal.id}" ${isReadOnly||!isEnabled?'disabled':''} aria-label="${esc(cal.displayName)} 동기화 방향">
     <option value="read_only" ${syncDirection==='read_only'?'selected':''}>${locale==='en'?'Read-only':'읽기 전용'}</option>
     <option value="two_way" ${syncDirection==='two_way'?'selected':''} ${isReadOnly?'disabled':''}>${locale==='en'?'Two-way':'양방향'}</option>
    </select>
    <button type="button" class="secondary small-action-btn" data-action="sync-single" data-ext-id="${cal.id}" ${isEnabled?'':'disabled'} aria-label="${esc(cal.displayName)} ${locale==='en'?'Sync':'동기화'}">${locale==='en'?'Sync':'동기화'}</button>
   </div>
  </div>`;
 }).join('');
}

function renderGoogleTabView(){
 const hasGoogle=Boolean(me?.user?.hasGoogleCalendar);
 const badge=$('#google-tab-status-badge');
 if(badge){
  badge.className=hasGoogle?'status-badge connected':'status-badge';
  badge.textContent=hasGoogle?(locale==='en'?'Connected':'연동됨'):(locale==='en'?'Not connected':'연결되지 않음');
 }
 const actions=$('#google-tab-actions');
 if(actions){
  const next=encodeURIComponent(location.pathname+location.search);
  if(hasGoogle){
   actions.innerHTML=`<button type="button" id="btn-open-google-import" class="primary full">${locale==='en'?'Import Google Calendar':'Google 캘린더 불러오기'}</button>`;
   $('#btn-open-google-import')?.addEventListener('click',()=>{
    
    openGoogleImportDialog();
   });
  }else{
   actions.innerHTML=me.providers?.google
    ?`<a class="secondary full link-btn-block" href="/auth/google?link=true&next=${next}">${locale==='en'?'Connect Google Calendar':'Google 캘린더 권한 연결'}</a>`
    :`<p class="muted small">${locale==='en'?'Google Calendar integration is coming soon.':'Google 캘린더 연동 준비 중입니다.'}</p>`;
  }
 }
}

$('#btn-open-google-import')?.addEventListener('click',()=>{
 
 openGoogleImportDialog();
});

$('#icloud-connect-form')?.addEventListener('submit',async e=>{
 e.preventDefault();
 const btn=$('#btn-connect-icloud');
 const emailInput=$('#icloud-email-input');
 const pwInput=$('#icloud-password-input');
 const errEl=$('#icloud-connect-error');
 const email=emailInput.value.trim();
 const password=pwInput.value.trim();
 if(!email||!password)return;

 const originalText=btn.textContent;
 btn.disabled=true;
 btn.textContent=locale==='en'?'Connecting to iCloud…':'iCloud 연결 중…';
 errEl.textContent='';
 try{
  await api('/api/me/calendar-connections/icloud','POST',{email,password});
  pwInput.value='';
  me=await api('/api/me');
  await refreshICloudCalendars();
  renderCalendarListUI();
  renderMobileProfile();
  await loadCalendarIntegrations();
  toast(locale==='en'?'Connected to Apple iCloud Calendar.':'iCloud 캘린더를 연결했어요.');
 }catch(err){
  errEl.textContent=err.message;
 }finally{
  btn.disabled=false;
  btn.textContent=originalText;
 }
});

$('#btn-sync-icloud-now')?.addEventListener('click',async()=>{
 if(!currentICloudConnection)return;
 const btn=$('#btn-sync-icloud-now');
 const prevText=btn.textContent;
 btn.disabled=true;
 btn.textContent=locale==='en'?'Syncing…':'동기화 중…';
 $('#icloud-sync-status-msg').textContent='';
 try{
  const syncResult=await api(`/api/me/calendar-connections/${currentICloudConnection.id}/sync`,'POST',{});
  me=await api('/api/me');
  await refreshICloudCalendars();
  if(current){events=await api(`/api/calendars/${current.id}/events`);}
  renderCalendarListUI();
  renderCalendar();
  await loadCalendarIntegrations();
  const failures=(syncResult.results||[]).filter(result=>result.ok===false);
  if(failures.length)throw new Error(failures[0].error||'iCloud 동기화에 실패했습니다.');
  if(!syncResult.results?.length){
   toast(locale==='en'?'Enable a calendar to sync.':'동기화할 캘린더를 활성화해 주세요.');return;
  }
  if(syncResult.results.every(result=>result.skipped)){
   const inProgress=syncResult.results.every(result=>result.reason==='Sync already in progress');
   toast(inProgress?(locale==='en'?'Sync is already in progress.':'이미 동기화가 진행 중입니다. 잠시 후 확인해 주세요.'):(locale==='en'?'Check the iCloud connection and enabled calendars.':'iCloud 연결 상태와 캘린더 활성화 여부를 확인해 주세요.'));return;
  }
  toast(locale==='en'?'Synced with iCloud Calendar.':'iCloud 캘린더와 동기화했어요.');
 }catch(err){
  $('#icloud-sync-status-msg').textContent=err.message;
  $('#icloud-sync-status-msg').hidden=false;
  toast(err.message);
 }finally{
  btn.disabled=false;
  btn.textContent=prevText;
 }
});

$('#icloud-calendars-list')?.addEventListener('change',async e=>{
 const toggle=e.target.closest('[data-action="toggle-cal"]');
 if(toggle){
  const extId=toggle.dataset.extId;
  const isEnabled=toggle.checked;
  toggle.disabled=true;
  try{
   await api(`/api/me/external-calendars/${extId}`,'PATCH',{isEnabled});
   me=await api('/api/me');
   await refreshICloudCalendars();
   if(current)events=await api(`/api/calendars/${current.id}/events`);
   renderCalendarListUI();
   renderCalendar();
   await loadCalendarIntegrations();
   toast(locale==='en'?'Saved calendar settings.':'캘린더 설정을 저장했어요.');
  }catch(err){
   toggle.checked=!isEnabled;
   toast(err.message);
  }finally{
   toggle.disabled=false;
  }
  return;
 }

 const dirSelect=e.target.closest('[data-action="select-direction"]');
 if(dirSelect){
  const extId=dirSelect.dataset.extId;
  const syncDirection=dirSelect.value;
  dirSelect.disabled=true;
  try{
   await api(`/api/me/external-calendars/${extId}`,'PATCH',{syncDirection});
   await refreshCalendarMetadata();
   toast(locale==='en'?'Sync direction updated.':'동기화 방향을 저장했어요.');
  }catch(err){
   toast(err.message);
   await loadCalendarIntegrations();
  }finally{
   dirSelect.disabled=false;
  }
 }
});

$('#icloud-calendars-list')?.addEventListener('click',async e=>{
 const syncBtn=e.target.closest('[data-action="sync-single"]');
 if(syncBtn){
  const extId=syncBtn.dataset.extId;
  const prevText=syncBtn.textContent;
  syncBtn.disabled=true;
  syncBtn.textContent='…';
  try{
   const syncResult=await api(`/api/me/external-calendars/${extId}/sync`,'POST',{});
   if(syncResult.skipped){
    toast(syncResult.reason==='Sync already in progress'?(locale==='en'?'Sync is already in progress.':'이미 동기화가 진행 중입니다. 잠시 후 확인해 주세요.'):(locale==='en'?'Check the iCloud connection and enabled calendars.':'iCloud 연결 상태와 캘린더 활성화 여부를 확인해 주세요.'));return;
   }
   await refreshICloudCalendars();
   if(current)events=await api(`/api/calendars/${current.id}/events`);
   renderCalendarListUI();
   renderCalendar();
   await loadCalendarIntegrations();
   toast(locale==='en'?'Calendar synced.':'캘린더를 동기화했어요.');
  }catch(err){
   toast(err.message);
  }finally{
   syncBtn.disabled=false;
   syncBtn.textContent=prevText;
  }
 }
});

$('#btn-open-disconnect-icloud')?.addEventListener('click',()=>{
 $('#icloud-disconnect-dialog').showModal();
});

async function disconnectICloud(deleteEvents){
 if(!currentICloudConnection)return;
 const connId=currentICloudConnection.id;
 try{
  await api(`/api/me/calendar-connections/${connId}`,'DELETE',{deleteEvents});
  $('#icloud-disconnect-dialog').close();
  me=await api('/api/me');
  calendars=await api('/api/calendars');
  if(current&&!calendars.find(c=>c.id===current.id)){
   current=calendars[0]||null;
   selectedCalendarIds=new Set(calendars.map(c=>c.id));
   saveSelectedCalendars();
  }
  if(current)events=await api(`/api/calendars/${current.id}/events`);
  else events=[];
  renderCalendarListUI();
  renderMobileProfile();
  renderCalendar();
  await loadCalendarIntegrations();
  toast(locale==='en'?'iCloud Calendar disconnected.':'iCloud 캘린더 연결을 해제했어요.');
 }catch(err){
  toast(err.message);
 }
}

$('#btn-disconnect-keep')?.addEventListener('click',()=>disconnectICloud(false));
$('#btn-disconnect-delete')?.addEventListener('click',()=>disconnectICloud(true));

document.addEventListener('click',e=>{
 const b=e.target.closest('[data-open-integrations]');
 if(b){
  const tab=b.dataset.openIntegrations||'icloud';
  
  openCalendarIntegrationsDialog(tab);
  return;
 }
});

let checkingCalendarAccess=false, denyingCalendarAccess=false;
function concealCalendar(){
 if($('#sync-status'))$('#sync-status').textContent='캘린더 연결 확인 중...';
}
function revealCalendar(){
 const root=$('#workspace-root');
 if(root){root.classList.remove('access-concealed');root.inert=false;}
 $('#settings-page')?.classList.remove('access-concealed');
 if($('#settings-page'))$('#settings-page').inert=false;
}
async function denyCalendarAccess(message){
 if(denyingCalendarAccess||deletingCalendarId===current?.id)return;
 denyingCalendarAccess=true;
 closeSettingsPage();revealCalendar();
 connection?.close();connection=null;
 connected=false;events=[];sessions=[];current=null;calendars=[];dateNotes.clear();monthNotes.clear();wiki=null;wikiPostsState=null;notesRequest++;monthNotesRequest++;
 selectedEvent=null;copiedEvent=null;dragEvent=null;editing=null;managedCalendar=null;loginDevices?.clear();aiConnections?.clear();
 assigneeRosters.clear();assigneeFormRequest++;showAssigneeLanes=false;laneScrollKey='';
 document.querySelectorAll('dialog[open]').forEach(dialog=>dialog.close());
 document.querySelectorAll('dialog form,#settings-page form').forEach(form=>form.reset());
 ['#agenda-list','#presence-list','#mobile-presence-list','#mobile-profile-calendars','#mobile-menu-calendars','#calendar-details-members','#calendar-details-invites'].forEach(id=>{const el=$(id);if(el)el.innerHTML='';});
 if($('#sync-status'))$('#sync-status').textContent='접속 상태 확인 중...';
 sessionStorage.removeItem('calendar');history.replaceState({},'','/');toast(message);
 try{await boot();}finally{denyingCalendarAccess=false;}
}
async function validateCalendarAccess(conceal=false){
 if(!current||denyingCalendarAccess||deletingCalendarId===current.id)return;
 if(conceal)concealCalendar();
 if(checkingCalendarAccess)return;
 const id=current.id;checkingCalendarAccess=true;
 try{
  const response=await fetch(`/api/calendars/${id}/access`,{cache:'no-store',signal:AbortSignal.timeout(8000)});
  if(current?.id!==id)return;
  if(response.status===401||response.status===403){await denyCalendarAccess('접속 권한이 종료됐어요.');return;}
  if(!response.ok)throw new Error('접속 권한 확인 실패');
  const data=await response.json();
  if(current?.id!==id)return;
  revealCalendar();
  if(current.role!==data.role)await refreshCalendarMetadata();
 }catch(error){if(current?.id===id)concealCalendar();}
 finally{checkingCalendarAccess=false;}
}
$('#retry-access-check')?.addEventListener('click',()=>validateCalendarAccess(true));
setInterval(()=>validateCalendarAccess(),60000);
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')validateCalendarAccess();});
window.addEventListener('online',()=>validateCalendarAccess());
document.addEventListener('click',async e=>{
 const button=e.target.closest('[data-end-session]');
 if(!button||button.disabled||current?.role!=='owner')return;
 const id=current.id;
 if(!confirm(`${button.dataset.sessionName}님의 이 기기 세션을 종료할까요? 해당 기기는 로그아웃됩니다.`))return;
 button.disabled=true;
 try{
  await api(`/api/calendars/${id}/stream/${button.dataset.endSession}`,'DELETE',{});
  toast('접속 세션을 종료했어요.');
 }catch(error){toast(error.message);button.disabled=false;}
});

function renderAccountName(){
 if(!me.user||!$('#workspace-root'))return;
 const profile=$('.sidebar-profile');
 if(profile){
  profile.querySelector('.avatar').textContent=me.user.name.slice(0,1);
  profile.querySelector('span:nth-child(2)').firstChild.textContent=me.user.name;
 }
 $('#mobile-menu-account').textContent=me.user.name;
 $('#settings-user-name').textContent=me.user.name;
 $('#settings-user-avatar').textContent=me.user.name.slice(0,1);
 renderMobileProfile();
}
$('#profile-name-form').onsubmit=async e=>{
 e.preventDefault();
 const form=e.currentTarget, submit=form.querySelector('[type=submit]');
 const userId=me.user?.id, name=form.elements.name.value.trim();
 if(!name){$('#profile-name-error').textContent='이름을 입력해 주세요.';form.elements.name.focus();return;}
 submit.disabled=true;submit.textContent='저장 중…';$('#profile-name-error').textContent='';
 try{
  const result=await api('/api/me','PATCH',{name});
  if(me.user?.id!==userId)return;
  me.user={...me.user,...result.user};form.elements.name.value=result.user.name;
  renderAccountName();toast('이름을 변경했어요.');
 }catch(error){$('#profile-name-error').textContent=error.message;}
 finally{submit.disabled=false;submit.textContent='이름 저장';}
};

function noteDateMarker(date){return dateNotes.get(date)?.content?.trim()?'<span class="date-note-dot" role="img" aria-label="메모 있음"></span>':'';}
async function loadDateNotes(){
 if(!current)return;
 const id=current.id, request=++notesRequest;
 const rows=await api(`/api/calendars/${id}/notes`);
 if(current?.id!==id||request!==notesRequest)return;
 dateNotes.clear();rows.forEach(note=>dateNotes.set(note.date,note));
 renderCalendar();
}
function monthNoteMarker(mKey){
 return monthNotes.get(mKey)?.content?.trim()?'<span class="month-note-dot" role="img" aria-label="월 메모 있음" title="월 메모 있음"></span>':'';
}
async function loadMonthNotes(){
 if(!current)return;
 const id=current.id, request=++monthNotesRequest;
 const rows=await api(`/api/calendars/${id}/month-notes`);
 if(current?.id!==id||request!==monthNotesRequest)return;
 monthNotes.clear();rows.forEach(note=>monthNotes.set(note.month,note));
 renderCalendar();
}

function calendarPageUrl(cal, mode='calendar', post=''){
 const params=new URLSearchParams();
 const account=sandboxMode?'demo':me.user?.accountKey;
 if(account)params.set('account',account);
 if(sandboxMode)params.set('try','1');
 if(mode!=='calendar')params.set('view',mode);
 if(post)params.set('post',post);
 const path='/'+encodeURIComponent(mode==='wiki'?cal.id:cal.slug||cal.id);
 return path+(params.size?'?'+params:'');
}
function updateCalendarAddress(mode, post='', replace=false){
 if(!current)return;
 const url=calendarPageUrl(current,mode,post);
 if(url===location.pathname+location.search)return;
 history[replace?'replaceState':'pushState']({calendar:current.id},'',url);
}
function setCalendarWorkspace(mode){
 updateCalendarAddress(mode);
 boardInbox.setWorkspaceMode(mode);
 if(['calendar','todo'].includes(mode))saveViewMode(mode);
 if(mode==='wiki'&&current)wiki?.open('',undefined,{updateUrl:false});
}
function restoreCalendarView(){
 const params=new URLSearchParams(location.search);
 const mode=params.get('view');
 boardInbox.setWorkspaceMode(mode);
 const slug=location.pathname.split('/')[1];
 if(!current || (slug!==current.id && slug!==current.slug))return;
 if(mode==='wiki')wiki?.open(params.get('post')||'',undefined,{updateUrl:false});
 if(current && (mode==='wiki'||mode==='board'||mode==='todo'||!mode) &&
    [...params.keys()].every(name=>['account','view','post','try'].includes(name))){
  updateCalendarAddress(mode||'calendar',mode==='wiki'?params.get('post')||'':'',true);
 }
}

// Remembers whether the member's home view is the calendar or the To Do List.
function saveViewMode(mode){
 if(sandboxMode||!me?.user||me.user.viewMode===mode)return;
 me.user.viewMode=mode;
 try{localStorage.setItem('moa_cached_me',JSON.stringify(me));}catch{}
 api('/api/me','PATCH',{viewMode:mode}).catch(()=>{});
}
function openHomeViewChooser(){
 const en=locale==='en',ja=locale==='ja';
 const t=(ko,e,j)=>en?e:ja?j:ko;
 const dlg=document.createElement('dialog');
 dlg.className='home-view-dialog';
 dlg.setAttribute('aria-labelledby','home-view-title');
 dlg.innerHTML=`<h2 id="home-view-title">${t('어떻게 시작할까요?','How would you like to start?','どちらで始めますか？')}</h2>
  <p class="muted small">${t('나중에 언제든 메뉴의 Calendar / To Do List 버튼으로 바꿀 수 있어요.','You can switch any time from Calendar / To Do List in the menu.','あとからメニューの Calendar / To Do List でいつでも切り替えられます。')}</p>
  <div class="home-view-options">
   <button type="button" data-home-view="calendar">${navIcon('calendar',28)}<strong>${t('달력 모드','Calendar','カレンダー')}</strong><small>${t('날짜별 일정을 달력으로 함께 봐요','See shared events on a calendar','日付ごとの予定をカレンダーで共有')}</small></button>
   <button type="button" data-home-view="todo">${navIcon('todo',28)}<strong>To Do List</strong><small>${t('언제까지 누가 무엇을 할지 목록으로 봐요','Who does what by when, as a list','いつまでに誰が何をするかをリストで')}</small></button>
  </div>${renderOnboardingTemplatesHtml()}`;
 document.body.append(dlg);
 attachOnboardingTemplateHandlers(dlg.querySelector('#onboarding-templates'),()=>{
  dlg.close();dlg.remove();saveViewMode('calendar');
 });
 dlg.addEventListener('cancel',e=>e.preventDefault());
 dlg.querySelectorAll('[data-home-view]').forEach(btn=>btn.onclick=()=>{
  const mode=btn.dataset.homeView;
  dlg.close();dlg.remove();
  if(current)setCalendarWorkspace(mode);else saveViewMode(mode);
 });
 dlg.showModal();
}

function wikiState(){
 if(!wikiPostsState || wikiPostsState.id!==current?.id){
  wikiPostsState={id:current?.id,posts:new Map(),request:0,loading:false,loaded:false};
 }
 return wikiPostsState;
}
async function loadWikiPosts(force=false){
 if(!current)return;
 const state=wikiState();
 if(!force && (state.loading||state.loaded))return;
 const request=++state.request;
 state.loading=true;
 renderWiki();
 try{
  const posts=await api(`/api/calendars/${state.id}/wiki-posts`);
  if(state.request!==request)return;
  state.posts=new Map(posts.map(post=>[post.id,post]));
  state.loaded=true;
 }finally{
  if(state.request===request){
   state.loading=false;
   if(current?.id===state.id)renderWiki();
  }
 }
}
function refreshOpenWiki(calendarId){
 if(current?.id!==calendarId)return;
 if(boardInbox.getWorkspaceMode()==='wiki')loadWikiPosts(true).catch(e=>toast(e.message));
 else if(wikiPostsState?.id===calendarId){wikiPostsState.loaded=false;}
}
function renderWiki(){
 const root=$('#wiki-view');
 if(!root||root.hidden)return;
 wiki ||= createWiki({
  locale,esc,getCalendar:()=>current,getUser:()=>me.user?.id,
  pages:()=>new Map(wikiState().posts),loading:()=>wikiState().loading,defaultDate:()=>selected,
  link:post=>calendarPageUrl(current,'wiki',post),
  navigate:post=>updateCalendarAddress('wiki',post),
  members:async id=>sandboxMode?[{id:'sb-u1',name:locale==='en'?'Jiyoung':'지영'},{id:'sb-u2',name:locale==='en'?'Minsu':'민수'}]:(await api(`/api/calendars/${id}/details`)).members,
  save:async(id,post,draft)=>{
   const state=wikiState();
   const path=`/api/calendars/${id}/wiki-posts`+(post?'/'+post:'');
   const data={content:draft.content,...(post?{version:draft.version}:{}),
    ...(!draft.legacy?{title:draft.title,period:draft.period}:{})};
   const saved=await api(path,post?'PATCH':'POST',data);
   if(state.id===id && current?.id===id){
    if(saved.legacy && !saved.content)state.posts.delete(saved.id);
    else state.posts.set(saved.id,saved);
    loadWikiPosts(true).catch(e=>toast(e.message));
    if(saved.legacy){
     const monthly=saved.period.length===7;
     const notes=monthly?monthNotes:dateNotes;
     notes.set(saved.period,saved);
     renderCalendar();
    }
   }
   return saved.legacy && !saved.content ? null : saved;
  },
  reload:()=>loadWikiPosts(true)
 });
 wiki.render(root);
}
function openWikiPage(key){
 boardInbox.setWorkspaceMode('wiki');
 if(!current)return;
 const legacyId=(key.length===7?'month-':'day-')+key;
 const oldNote=(key.length===7?monthNotes:dateNotes).get(key);
 if(wikiState().posts.has(legacyId) || oldNote?.content)wiki?.open(legacyId,undefined,{filterPeriod:key});
 else wiki?.open('',undefined,{period:key,filterPeriod:key});
}

let migrationSources=[],migrationTargets=[],migrationPreview=null,migrationResult=null,migrationLoading=0,migrationBusy=false;
function invalidateMigrationPreview(){
 migrationPreview=null;$('#migration-preview').hidden=true;$('#migration-result').hidden=true;
 $('#migration-share-consent').checked=false;$('#migration-commit-btn').disabled=true;
 $('#migration-error').textContent='';
}
function renderMigrationSources(){
 const target=$('#migration-target').value;
 $('#migration-sources').innerHTML=['google','icloud','moa'].map(provider=>{
  const sources=migrationSources.filter(s=>s.provider===provider);
  if(!sources.length)return '';
  const title={google:'Google',icloud:'Apple iCloud',moa:'모아'}[provider];
  return `<div class="migration-source-group"><h4>${title}</h4>${sources.map(source=>{
   const isTarget=source.id==='moa:'+target;
   return `<label><input type="checkbox" name="migration-source" value="${esc(source.id)}" ${isTarget?'disabled':provider!=='moa'?'checked':''}><span>${esc(source.name)}</span>${isTarget?'<small>대상 캘린더</small>':''}</label>`;
  }).join('')}</div>`;
 }).join('')||'<p class="muted small">가져올 캘린더가 없어요. iCloud 또는 Google을 먼저 연결하세요.</p>';
}
async function loadMigrationSources(){
 if(migrationBusy)return;
 const request=++migrationLoading;
 invalidateMigrationPreview();
 $('#migration-preview-btn').disabled=true;
 $('#migration-source-status').textContent='캘린더를 불러오는 중…';
 try{
  const result=await api('/api/me/calendar-migration/sources');
  if(request!==migrationLoading)return;
  migrationSources=result.sources;migrationTargets=result.targets;
  $('#migration-target').innerHTML=migrationTargets.length?migrationTargets.map(target=>`<option value="${esc(target.id)}">${esc(target.name)}</option>`).join(''):'<option value="">편집할 수 있는 모아 캘린더가 없어요.</option>';
  const preferred=migrationTargets.find(t=>t.id===migrationResult?.id)||migrationTargets.find(t=>t.id===current?.id);
  if(preferred)$('#migration-target').value=preferred.id;
  renderMigrationSources();
  const next=encodeURIComponent('/settings/migrate');
  $('#migration-source-status').innerHTML=(result.errors||[]).map(error=>`<div class="migration-source-warning">${esc(error.message)}${error.needsAuthorization?`<br><a href="/auth/google?link=true&next=${next}">전체 Google 캘린더 권한 연결 ↗</a>`:''}</div>`).join('');
  if(!migrationTargets.length)$('#migration-error').textContent='캘린더 관리에서 모아 캘린더를 먼저 만들어 주세요.';
  $('#migration-preview-btn').disabled=!migrationSources.length||!migrationTargets.length;
 }catch(error){
  if(request!==migrationLoading)return;
  $('#migration-source-status').textContent='';$('#migration-error').textContent=error.message;
 }
}
function initializeMigrationUI(){
 const now=new Date(),from=new Date(now),to=new Date(now);
 from.setFullYear(from.getFullYear()-1);to.setFullYear(to.getFullYear()+1);
 $('#migration-from').value=dateKey(from);$('#migration-to').value=dateKey(to);
 $('#migration-preview-form').onchange=e=>{
  if(migrationBusy)return;
  invalidateMigrationPreview();
  if(e.target.id==='migration-target')renderMigrationSources();
 };
 $('#migration-select-all').onclick=()=>{
  if(migrationBusy)return;
  const inputs=[...document.querySelectorAll('#migration-sources input:not(:disabled)')];
  const checked=!inputs.every(input=>input.checked);
  inputs.forEach(input=>input.checked=checked);invalidateMigrationPreview();
 };
 $('#migration-preview-form').onsubmit=async e=>{
  e.preventDefault();if(migrationBusy)return;
  invalidateMigrationPreview();
  const input={targetId:$('#migration-target').value,sourceIds:[...document.querySelectorAll('#migration-sources input:checked:not(:disabled)')].map(input=>input.value),from:$('#migration-from').value,to:$('#migration-to').value,deduplicate:$('#migration-deduplicate').checked};
  if(!input.sourceIds.length){$('#migration-error').textContent='가져올 캘린더를 하나 이상 선택해 주세요.';return;}
  const request=++migrationLoading,button=$('#migration-preview-btn');
  migrationBusy=true;button.disabled=true;button.textContent='가져올 일정을 확인하는 중…';
  $('#migration-preview-form').querySelectorAll('input,select,button').forEach(control=>control.disabled=true);
  try{
   const result=await api('/api/me/calendar-migration/preview','POST',input);
   if(request!==migrationLoading)return;
   migrationPreview=result;
   $('#migration-preview-summary').textContent=locale==='en'?`${result.total} events found · ${result.imported} to import into ${result.targetName} · ${result.skipped} duplicates skipped`:`총 ${result.total}개 일정 중 ${result.imported}개를 ‘${result.targetName}’에 가져옵니다. 중복 ${result.skipped}개는 건너뜁니다.`;
   $('#migration-preview-counts').innerHTML=result.counts.map(source=>`<div class="migration-count-row"><span>${esc(({google:'Google',icloud:'iCloud',moa:'모아'}[source.provider]))} · ${esc(source.name)}</span><strong>${source.count}${locale==='en'?' events':'개'}</strong></div>`).join('');
   $('#migration-preview').hidden=false;
   $('#migration-share-consent').disabled=!result.imported;
   $('#migration-preview').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(error){$('#migration-error').textContent=error.message;}
  finally{
   migrationBusy=false;button.textContent='가져올 일정 미리보기';
   $('#migration-preview-form').querySelectorAll('input,select,button').forEach(control=>control.disabled=false);
   const targetInput=[...document.querySelectorAll('#migration-sources input')].find(input=>input.value==='moa:'+$('#migration-target').value);
   if(targetInput)targetInput.disabled=true;
  }
 };
 $('#migration-share-consent').onchange=e=>$('#migration-commit-btn').disabled=!migrationPreview?.imported||!e.target.checked||migrationBusy;
 $('#migration-commit-btn').onclick=async()=>{
  if(migrationBusy||!migrationPreview||!$('#migration-share-consent').checked)return;
  const button=$('#migration-commit-btn'),previewId=migrationPreview.previewId;
  migrationBusy=true;button.disabled=true;button.textContent='일정을 가져오는 중…';
  $('#migration-preview-form').inert=true;$('#migration-share-consent').disabled=true;
  $('#migration-error').textContent='';
  try{
   migrationResult=await api('/api/me/calendar-migration/commit','POST',{previewId,shareAcknowledged:true});
   const result=migrationResult;
   $('#migration-preview').hidden=true;$('#migration-result').hidden=false;
   $('#migration-result-summary').textContent=locale==='en'?`Imported ${result.imported} events into ${result.targetName}. Skipped ${result.skipped} duplicates.`:`‘${result.targetName}’에 일정 ${result.imported}개를 가져왔어요. 중복 ${result.skipped}개는 건너뛰었어요.`;
   migrationPreview=null;
   try{await loadAllSelectedEvents();renderCalendar();}catch{toast('가져오기가 완료되었습니다. 캘린더를 새로고침해 주세요.');}
   $('#migration-result').scrollIntoView({behavior:'smooth',block:'start'});
  }catch(error){$('#migration-error').textContent=error.message;}
  finally{
   migrationBusy=false;button.textContent='선택한 캘린더로 가져오기';
   button.disabled=!migrationPreview;$('#migration-preview-form').inert=false;$('#migration-share-consent').disabled=false;
  }
 };
 $('#migration-view-target').onclick=()=>{if(migrationResult)selectCalendar(migrationResult.id);};
}

initializeSettingsPage();
initializeMigrationUI();
initializeLunarSettings();
initializeWeatherSettings();
registerServiceWorker();

const initialAuthPath = location.pathname.startsWith('/auth') || location.search.includes('error=');
if (!initialAuthPath && !location.pathname.startsWith('/invite/')) {
 renderShell();
 renderCalendar();
}
boot();

function renderGoogleImportAuthorization(){
 const connected=Boolean(me?.user?.hasGoogleCalendar), status=$('#google-import-authorization');
 if(!status)return;
 const next=encodeURIComponent(location.pathname+location.search);
 status.innerHTML=connected?(locale==='en'?'<p class="small">Google Calendar read access is connected.</p><button type="button" class="text-button danger" data-disconnect-google>Disconnect Google Calendar access</button>':'<p class="small">Google 캘린더 읽기 권한이 연결되어 있어요.</p><button type="button" class="text-button danger" data-disconnect-google>Google 캘린더 권한 해제</button>'):(locale==='en'?`<p class="small">Google sign-in and Calendar access are authorized separately.</p>${me.providers.google?`<a class="secondary full" href="/auth/google?link=true&next=${next}">Connect Google Calendar access</a>`:''}`:`<p class="small">Google 로그인과 캘린더 권한은 별도로 연결해요.</p>${me.providers.google?`<a class="secondary full" href="/auth/google?link=true&next=${next}">Google 캘린더 권한 연결</a>`:''}`);
 $('#btn-import-google').disabled=!connected;
}
document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-disconnect-google]');
 if(!button||button.disabled)return;
 if(!confirm('구글 캘린더 연결을 해제할까요? 로그인 계정과 이미 가져온 일정은 유지됩니다.'))return;
 button.disabled=true;
 try{
  const result=await api('/api/me/google-calendar','DELETE',{});
  me=await api('/api/me');renderMobileProfile();renderGoogleImportAuthorization();
  toast(translateMessage(result.remoteRevoked?'구글 캘린더 연결을 해제했어요.':'앱의 연결 정보는 삭제했어요. Google 계정 설정에서도 앱 권한을 철회해 주세요.'));
 }catch(error){toast(error.message);button.disabled=false;}
});

function openScheduleShareDialog(){
 if(!me?.user) return;
 const dialog=$('#schedule-share-dialog');
 if(!dialog) return;

 const select=$('#share-calendar-select');
 if(select){
  select.innerHTML='<option value="all">내 모든 캘린더 일정</option>'+
   calendars.map(c=>`<option value="${c.id}" ${current?.id===c.id?'selected':''}>${esc(c.name)}</option>`).join('');
 }

 const targetDateInput=$('#share-target-date');
 if(targetDateInput){
  targetDateInput.value=selected||todayKey();
 }

 $('#create-share-error').textContent='';
 $('#created-share-result').hidden=true;
 $('#create-schedule-share-form').reset();
 if(targetDateInput)targetDateInput.value=selected||dateKey(new Date());
 if(select&&current)select.value=current.id;
 $('#share-custom-expires-wrap').hidden=true;

 switchShareTab('create');
 loadScheduleSharesBadge();
 dialog.showModal();
}

function switchShareTab(tab){
 const isCreate=tab==='create';
 $('#tab-create-share').classList.toggle('active',isCreate);
 $('#tab-create-share').setAttribute('aria-selected',String(isCreate));
 $('#tab-manage-shares').classList.toggle('active',!isCreate);
 $('#tab-manage-shares').setAttribute('aria-selected',String(!isCreate));
 $('#panel-create-share').hidden=!isCreate;
 $('#panel-manage-shares').hidden=isCreate;

 if(!isCreate){
  loadScheduleSharesList();
 }
}

async function loadScheduleSharesBadge(){
 try{
  const list=await api('/api/schedule-shares');
  const badge=$('#share-count-badge');
  if(badge)badge.textContent=String(list.length);
 }catch{}
}

async function loadScheduleSharesList(){
 const listEl=$('#share-links-list');
 const statusEl=$('#share-list-status');
 if(!listEl) return;
 statusEl.textContent='공유 링크를 불러오는 중…';
 listEl.innerHTML='';

 try{
  const shares=await api('/api/schedule-shares');
  const badge=$('#share-count-badge');
  if(badge)badge.textContent=String(shares.length);

  if(shares.length===0){
   statusEl.textContent='';
   listEl.innerHTML='<div class="empty-shares-msg">생성된 공유 링크가 없습니다.<br>새 링크 만들기 탭에서 일정을 공유해 보세요.</div>';
   return;
  }

  statusEl.textContent=`총 ${shares.length}개의 공유 링크가 있습니다.`;
  listEl.innerHTML=shares.map(s=>{
   const isExpired=s.is_expired;
   const isRevoked=s.is_revoked;
   const statusClass=isRevoked?'revoked':isExpired?'expired':'active';
   const statusText=isRevoked?'공유 중단':isExpired?'만료됨':'공유 중';
   const periodMap={day:'하루',week:'일주일',month:'이번 달'};
   const periodLabel=periodMap[s.period]||s.period;

   let expText='만료 없음';
   if(s.expires_at){
    const expDate=new Date(s.expires_at);
    expText=`${expDate.getFullYear()}.${expDate.getMonth()+1}.${expDate.getDate()} ${String(expDate.getHours()).padStart(2,'0')}:${String(expDate.getMinutes()).padStart(2,'0')} 만료`;
   }

   let lastSeenText='조회 기록 없음';
   if(s.last_viewed_at){
    const lv=new Date(s.last_viewed_at);
    lastSeenText=`${lv.getFullYear()}.${lv.getMonth()+1}.${lv.getDate()} ${String(lv.getHours()).padStart(2,'0')}:${String(lv.getMinutes()).padStart(2,'0')}`;
   }

   return `
    <div class="share-item-card" data-share-id="${s.id}">
     <div class="share-card-header">
      <div class="share-card-title-group">
       <span class="share-status-pill ${statusClass}">${statusText}</span>
       <span class="share-period-pill">${periodLabel}</span>
       <strong class="share-card-title">${esc(s.title)}</strong>
      </div>
     </div>
     <div class="share-card-meta">
      <span>📅 기준일: <strong>${esc(s.target_date)}</strong></span>
      <span>⏳ ${expText}</span>
      <span>👥 방문자: <strong>${s.visitor_count||0}명</strong></span>
      <span>👁️ 총 조회: <strong>${s.total_views||0}회</strong></span>
      <span>🕒 최근: ${lastSeenText}</span>
     </div>
     <div class="share-card-url-box">
      <input type="text" value="${esc(s.url)}" readonly class="share-url-input">
      <button type="button" class="secondary share-copy-btn" data-url="${esc(s.url)}">복사</button>
      <a href="${esc(s.url)}" target="_blank" rel="noopener" class="secondary share-open-btn">열기 ↗</a>
     </div>
     <div class="share-card-actions">
      <button type="button" class="secondary share-visitors-toggle-btn" data-share-id="${s.id}">
       <span>👥 방문자 상세 확인 (${s.visitor_count||0}명)</span> <span class="arrow-icon">▾</span>
      </button>
      <button type="button" class="danger text-button share-delete-btn" data-share-id="${s.id}">삭제</button>
     </div>
     <div class="share-visitors-panel" id="visitors-panel-${s.id}" hidden>
      <div class="visitors-loading small muted">방문자 기록 불러오는 중…</div>
     </div>
    </div>
   `;
  }).join('');

  listEl.querySelectorAll('.share-copy-btn').forEach(btn=>{
   btn.onclick=async()=>{
    try{
     await navigator.clipboard.writeText(btn.dataset.url);
     toast('공유 링크를 복사했어요.');
    }catch{
     btn.previousElementSibling?.select();
     toast('링크를 선택했어요. 복사해 주세요.');
    }
   };
  });

  listEl.querySelectorAll('.share-delete-btn').forEach(btn=>{
   btn.onclick=async()=>{
    if(!confirm('이 공유 링크를 삭제할까요? 더 이상 이 링크로 일정을 볼 수 없습니다.'))return;
    try{
     await api(`/api/schedule-shares/${btn.dataset.shareId}`,'DELETE');
     toast('공유 링크를 삭제했어요.');
     loadScheduleSharesList();
     loadScheduleSharesBadge();
    }catch(e){
     toast(e.message);
    }
   };
  });

  listEl.querySelectorAll('.share-visitors-toggle-btn').forEach(btn=>{
   btn.onclick=()=>toggleShareVisitorsPanel(btn.dataset.shareId,btn);
  });

 }catch(err){
  statusEl.textContent='공유 목록을 불러오지 못했습니다: '+err.message;
 }
}

async function toggleShareVisitorsPanel(shareId,toggleBtn){
 const panel=$(`#visitors-panel-${shareId}`);
 if(!panel) return;

 const isHidden=panel.hidden;
 panel.hidden=!isHidden;
 toggleBtn.querySelector('.arrow-icon').textContent=isHidden?'▴':'▾';

 if(isHidden){
  panel.innerHTML='<div class="small muted">방문자 기록 불러오는 중…</div>';
  try{
   const data=await api(`/api/schedule-shares/${shareId}`);
   const visitors=data.visitors||[];

   if(visitors.length===0){
    panel.innerHTML='<div class="small muted" style="padding:12px;background:#f7faf5;border-radius:8px;text-align:center;">아직 이 링크를 조회한 방문자가 없습니다.</div>';
    return;
   }

   const totalViews=visitors.reduce((acc,v)=>acc+(v.view_count||1),0);

   panel.innerHTML=`
    <div class="visitors-summary-box">
     총 <strong>${visitors.length}명</strong>의 고유 방문자가 <strong>${totalViews}회</strong> 열람했습니다.
     <small class="muted" style="display:block;margin-top:2px;">(동일한 환경/기기에서의 재방문은 동일 사용자로 인식됩니다)</small>
    </div>
    <div class="visitors-list-cards">
     ${visitors.map((v,idx)=>{
      const firstDate=new Date(v.first_seen_at);
      const lastDate=new Date(v.last_seen_at);
      const firstStr=`${firstDate.getMonth()+1}/${firstDate.getDate()} ${String(firstDate.getHours()).padStart(2,'0')}:${String(firstDate.getMinutes()).padStart(2,'0')}`;
      const lastStr=`${lastDate.getMonth()+1}/${lastDate.getDate()} ${String(lastDate.getHours()).padStart(2,'0')}:${String(lastDate.getMinutes()).padStart(2,'0')}`;
      const isRepeat=v.view_count>1;

      return `
       <div class="visitor-item">
        <div class="visitor-top">
         <span class="visitor-name">👤 ${v.logged_user_name?`${esc(v.logged_user_name)} (로그인)`:`방문자 #${idx+1}`}</span>
         <span class="visitor-views-count ${isRepeat?'repeat':''}">${v.view_count}회 조회${isRepeat?' (재방문)':''}</span>
        </div>
        <div class="visitor-env">
         <span>📱 <strong>${esc(v.device_info)}</strong></span>
        </div>
        <div class="visitor-time small muted">
         <span>최초: ${firstStr}</span>
         ${isRepeat?`<span>최근: ${lastStr}</span>`:''}
         ${v.ip?`<span>IP: ${esc(v.ip.slice(0,18))}</span>`:''}
        </div>
       </div>
      `;
     }).join('')}
    </div>
   `;
  }catch(e){
   panel.innerHTML=`<div class="form-error">방문자 기록 오류: ${esc(e.message)}</div>`;
  }
 }
}

async function handleCreateScheduleShare(event){
 event.preventDefault();
 const form=$('#create-schedule-share-form');
 const errorEl=$('#create-share-error');
 const submitBtn=$('#submit-create-share');
 errorEl.textContent='';
 submitBtn.disabled=true;

 try{
  const period=form.elements.share_period.value;
  const calendarId=$('#share-calendar-select').value;
  const targetDate=$('#share-target-date').value;
  const expiresChoice=$('#share-expires-select').value;
  let expiresIn=expiresChoice;
  if(expiresChoice==='custom'){
   const customVal=$('#share-custom-expires').value;
   if(!customVal)throw new Error('만료 일시를 선택해 주세요.');
   expiresIn=zonedLocalToUtc(customVal,getEffectiveTimeZone()).toISOString();
  }
  const title=$('#share-title-input').value.trim();

  const result=await api('/api/schedule-shares','POST',{
   period,
   calendar_id:calendarId,
   target_date:targetDate,
   expires_in:expiresIn,
   title
  });

  $('#created-share-url').value=result.url;
  $('#open-created-share-btn').href=result.url;
  $('#created-share-result').hidden=false;
  syncNativeShareButtons();
  trackFunnel('share_link_created',{source:period});
  loadScheduleSharesBadge();
  toast('일정 공유 링크가 생성되었습니다!');
 }catch(err){
  errorEl.textContent=err.message;
 }finally{
  submitBtn.disabled=false;
 }
}

$('#tab-create-share')?.addEventListener('click',()=>switchShareTab('create'));
$('#tab-manage-shares')?.addEventListener('click',()=>switchShareTab('manage'));
$('#share-expires-select')?.addEventListener('change',e=>{
 $('#share-custom-expires-wrap').hidden=e.target.value!=='custom';
});
$('#create-schedule-share-form')?.addEventListener('submit',handleCreateScheduleShare);
$('#copy-created-share-btn')?.addEventListener('click',async()=>{
 const url=$('#created-share-url').value;
 try{
  await navigator.clipboard.writeText(url);
  toast('공유 링크가 클립보드에 복사되었습니다.');
 }catch{
  $('#created-share-url').select();
  toast('링크를 선택했습니다. 직접 복사해 주세요.');
 }
});
$('#native-share-created-btn')?.addEventListener('click',()=>{
 const url=$('#created-share-url')?.value;
 const title=$('#share-title-input')?.value?.trim()||'일정 공유 · 모아 캘린더';
 shareLink({title,text:'공유된 일정을 링크로 바로 확인해 보세요.',url,fallbackInput:$('#created-share-url'),copiedToast:'공유 링크가 클립보드에 복사되었습니다.'});
});
$('#view-all-shares-btn')?.addEventListener('click',()=>switchShareTab('manage'));
$('[data-mobile-action="schedule-share"]')?.addEventListener('click',()=>{
 $('#mobile-more-dialog')?.close();
 openScheduleShareDialog();
});

function renderEventLocationMaps(locationText){
 const box=$('#event-location-maps');
 if(!box)return;
 const urls=buildMapUrls(locationText);
 if(!urls){box.hidden=true;box.innerHTML='';return;}
 box.innerHTML=`<a class="event-map-link" href="${esc(urls.naver)}" target="_blank" rel="noopener noreferrer">📍 ${tr('네이버지도')} ↗</a><a class="event-map-link" href="${esc(urls.kakao)}" target="_blank" rel="noopener noreferrer">🗺️ ${tr('카카오맵')} ↗</a><a class="event-map-link" href="${esc(urls.google)}" target="_blank" rel="noopener noreferrer">🌐 ${tr('구글지도')} ↗</a>`;
 box.hidden=false;
}
$('#event-location-input')?.addEventListener('input',e=>renderEventLocationMaps(e.target.value));

// Phones keep the one-line input folded so the month starts near the top of the screen.
function setQuickAddOpen(open){
 quickAddOpen=open;
 $('#quick-add-form').classList.toggle('is-open',open);
 $('#quick-add-toggle').setAttribute('aria-expanded',String(open));
 if(open)$('#quick-add-input').focus();
}

function attachQuickAddHandlers(){
 const form=$('#quick-add-form');
 const input=$('#quick-add-input');
 const preview=$('#quick-add-preview');
 const submitBtn=$('#quick-add-submit');
 if(!form||!input)return;

 const updatePreview=()=>{
  const parsed=parseQuickAddInput(input.value,{baseDateKey:todayKey(),defaultDate:selected,locale});
  if(!parsed||!preview){
   if(preview){preview.hidden=true;preview.innerHTML='';}
   $('#quick-add-hint')?.classList.remove('is-previewing');
   return;
  }
  const datePart=parsed.start.slice(0,10);
  const timePart=parsed.all_day?(locale==='en'?'All day':'하루 종일'):`${parsed.start.slice(11,16)}–${parsed.end.slice(11,16)}`;
  const chips=[
   `<span class="quick-add-chip">📅 ${esc(datePart)} · ${esc(timePart)}</span>`,
   `<span class="quick-add-chip">${esc(parsed.title)}</span>`,
   parsed.location?`<span class="quick-add-chip">📍 ${esc(parsed.location)}</span>`:'',
   parsed.category?`<span class="quick-add-chip">#${esc(parsed.category)}</span>`:'',
   parsed.is_todo?`<span class="quick-add-chip">To Do</span>`:'',
   parsed.is_dday?`<span class="quick-add-chip">D-Day</span>`:''
  ].filter(Boolean);
  preview.innerHTML=chips.join('');
  preview.hidden=false;
  if($('#quick-add-hint'))$('#quick-add-hint').classList.add('is-previewing');
 };

 input.addEventListener('input',updatePreview);
 // IME-safe Enter submit (prevents premature Korean Hangul submission in Chrome/Firefox/Safari)
 input.addEventListener('keydown',e=>{
  if(e.key==='Enter'){
   e.preventDefault();
   if(e.isComposing||e.keyCode===229)return;
   form.requestSubmit();
  }
 });

 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(form.dataset.saving==='true')return;
  const parsed=parseQuickAddInput(input.value,{baseDateKey:todayKey(),defaultDate:selected,locale});
  if(!parsed){
   input.focus();
   return;
  }
  const target=defaultCalendar();
  if(!target){toast(tr('편집할 수 있는 캘린더가 없어요.'));return;}
  form.dataset.saving='true';
  if(submitBtn)submitBtn.disabled=true;
  try{
   await api(`/api/calendars/${target.id}/events`,'POST',withUtcEventPayload(parsed));
   input.value='';
   try{localStorage.setItem('moa_quick_add_used','1');}catch{}
   if($('#quick-add-hint'))$('#quick-add-hint').hidden=true;
   if(preview){preview.hidden=true;preview.innerHTML='';}
   selected=parsed.start.slice(0,10);
   month=new Date(`${selected}T12:00:00`);
   selectedCalendarIds.add(target.id);saveSelectedCalendars();
   if(!sandboxMode){
    try{
     if(localStorage.getItem('moa_first_event_tracked')!=='1'){
      localStorage.setItem('moa_first_event_tracked','1');
      trackFunnel('first_event_created',{source:'quick_add'});
     }
    }catch{}
   }
   await loadAllSelectedEvents();
   renderCalendar();
   toast(tr('일정을 저장했어요.'));
  }catch(err){
   toast(err.message);
  }finally{
   form.dataset.saving='false';
   if(submitBtn)submitBtn.disabled=false;
  }
 });
}

(function initPhase2Controls(){
 // 1. Theme select in Settings (light | dark, default light)
 const themeSelect=$('#theme-preference-select');
 if(themeSelect){
  themeSelect.value=getTheme();
  themeSelect.addEventListener('change',e=>{
   themeSelect.value=setTheme(e.target.value);
  });
  window.addEventListener('storage',e=>{
   if(e.key==='color-scheme')themeSelect.value=getTheme();
  });
 }

 // 2. Daily Morning Briefing settings
 const briefingToggle=$('#daily-briefing-toggle');
 const briefingTime=$('#daily-briefing-time');
 const briefingTestBtn=$('#daily-briefing-test-btn');
 const briefingStatus=$('#daily-briefing-status');

 async function loadBriefingSettings(){
  if(!briefingToggle||!me?.user||sandboxMode)return;
  try{
   const pref=await api('/api/push/briefing');
   briefingToggle.checked=Boolean(pref.enabled);
   if(briefingTime&&pref.briefing_time)briefingTime.value=pref.briefing_time;
  }catch{}
 }

 async function saveBriefingSettings(){
  if(!briefingToggle||!me?.user||sandboxMode)return;
  const loc=getSavedWeatherLocation();
  try{
   if(briefingToggle.checked&&!window.MoaAndroidBridge&&!window.MoaMacBridge&&'serviceWorker' in navigator&&'PushManager' in window){
    const sub=await getPushSubscription().catch(()=>null);
    if(!sub)await subscribeToPush().catch(()=>{});
   }
   await api('/api/push/briefing','PUT',{
    enabled:briefingToggle.checked,
    briefing_time:briefingTime?.value||'08:00',
    location_name:loc?.name||'서울',
    latitude:loc?.lat??37.5665,
    longitude:loc?.lon??126.9780
   });
   if(briefingStatus)briefingStatus.textContent=tr('아침 브리핑 설정을 저장했어요.');
  }catch(err){
   if(briefingStatus)briefingStatus.textContent=err.message;
  }
 }

 briefingToggle?.addEventListener('change',saveBriefingSettings);
 briefingTime?.addEventListener('change',saveBriefingSettings);
 briefingTestBtn?.addEventListener('click',async()=>{
  briefingTestBtn.disabled=true;
  if(briefingStatus)briefingStatus.textContent=tr('전송 중…');
  try{
   const res=await api('/api/push/briefing/test','POST',{});
   if(briefingStatus)briefingStatus.textContent=res.preview?`${tr('아침 브리핑 미리보기를 발송했어요!')} — ${res.preview}`:tr('아침 브리핑 미리보기를 발송했어요!');
  }catch(err){
   if(briefingStatus)briefingStatus.textContent=err.message;
  }finally{
   briefingTestBtn.disabled=false;
  }
 });
 document.addEventListener('click',e=>{
  if(e.target.closest('[data-settings-section="preferences"]'))loadBriefingSettings();
 });

 // 3. Offline banner & Service Worker registration for offline-read PWA
 const updateOnlineState=()=>{
  const banner=$('#offline-banner');
  if(banner)banner.hidden=navigator.onLine!==false;
 };
 window.addEventListener('online',updateOnlineState);
 window.addEventListener('offline',updateOnlineState);
 if('serviceWorker' in navigator&&!window.MoaMacBridge){
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
 }
})();

// Phase 3: Free-slot overlap helper, Event Collaboration (RSVP/Reactions/Comments), Activity Feed & Time Polls
const PHASE3_REACTION_EMOJIS=['👍','❤️','🎉','🔥','👀','🙏'];

function renderWeekFreeSlotsHtml(dateKey,dayItems){
 const busy=new Set();
 for(const ev of dayItems){
  if(!ev||ev.is_cancelled)continue;
  if(ev.all_day){for(let h=9;h<21;h++)busy.add(h);continue;}
  const sDate=String(ev.start||'').slice(0,10),eDate=String(ev.end||'').slice(0,10);
  const sH=dateKey===sDate?Number(String(ev.start).slice(11,13)):0;
  const eHraw=dateKey===eDate?Number(String(ev.end).slice(11,13)):24;
  const eM=dateKey===eDate?Number(String(ev.end).slice(14,16)):0;
  const eH=eM>0?eHraw+1:eHraw;
  for(let h=Math.max(9,sH);h<Math.min(21,eH);h++)busy.add(h);
 }
 const blocks=[];
 let startH=null;
 for(let h=9;h<=21;h++){
  const free=h<21&&!busy.has(h);
  if(free&&startH===null)startH=h;
  else if(!free&&startH!==null){
   blocks.push(`${String(startH).padStart(2,'0')}:00–${String(h).padStart(2,'0')}:00`);
   startH=null;
  }
 }
 if(!blocks.length)return '';
 return `<div class="week-free-slots" title="${tr('빈 시간 보기')}">🟢 ${blocks.slice(0,2).join(', ')}</div>`;
}

let activeCollabEventId=null;
async function loadEventCollaboration(eventId){
 const section=$('#event-collab-section');
 if(!section||!eventId||sandboxMode||!me?.user)return;
 activeCollabEventId=eventId;
 try{
  const data=await api(`/api/events/${eventId}/collaboration`);
  if(activeCollabEventId!==eventId)return;
  const hasActivity=(data.rsvps?.length||0)>0||(data.comments?.length||0)>0||(data.reactions?.length||0)>0;
  // Progressive disclosure: only show collaboration controls on shared calendars (2+ members) or when activity exists
  if((data.memberCount||1)<2&&!hasActivity){
   section.hidden=true;
   return;
  }
  section.hidden=false;
  const metaParts=[];
  if(data.creatorName)metaParts.push(`${locale==='en'?'Created by':'작성'}: ${data.creatorName}`);
  if(data.updaterName&&data.updaterName!==data.creatorName)metaParts.push(`${locale==='en'?'Edited by':'수정'}: ${data.updaterName}`);
  if($('#event-collab-meta'))$('#event-collab-meta').textContent=metaParts.join(' · ');

  const myRsvp=(data.rsvps||[]).find(r=>r.user_id===data.currentUserId)?.status||'';
  section.querySelectorAll('[data-rsvp-status]').forEach(btn=>{
   btn.classList.toggle('active',btn.dataset.rsvpStatus===myRsvp);
   btn.setAttribute('aria-pressed',String(btn.dataset.rsvpStatus===myRsvp));
  });
  const rsvpList=$('#event-rsvp-list');
  if(rsvpList){
   const badgeMap={going:'✓',maybe:'△',declined:'✕'};
   rsvpList.innerHTML=(data.rsvps||[]).map(r=>`<span class="rsvp-chip">${badgeMap[r.status]||''} ${esc(r.name)}</span>`).join('');
  }

  const reactBar=$('#event-reactions-bar');
  if(reactBar){
   reactBar.innerHTML=PHASE3_REACTION_EMOJIS.map(emoji=>{
    const matches=(data.reactions||[]).filter(r=>r.emoji===emoji);
    const active=matches.some(r=>r.user_id===data.currentUserId);
    return `<button type="button" class="reaction-chip ${active?'active':''}" data-react-emoji="${emoji}" aria-pressed="${active}">${emoji}${matches.length?` <span>${matches.length}</span>`:''}</button>`;
   }).join('');
  }

  const commentsEl=$('#event-comments-list');
  if(commentsEl){
   commentsEl.innerHTML=(data.comments||[]).length
    ?(data.comments||[]).map(c=>{
      const canDel=c.user_id===data.currentUserId||data.canModerate;
      return `<div class="comment-item"><div class="comment-item-head"><strong>${esc(c.name)}</strong>${canDel?`<button type="button" class="comment-delete-btn" data-delete-comment="${esc(c.id)}" aria-label="삭제">✕</button>`:''}</div><div>${esc(c.body)}</div></div>`;
     }).join('')
    :`<p class="small muted" style="margin:0">${locale==='en'?'No comments yet.':'아직 댓글이 없어요.'}</p>`;
  }
 }catch{
  section.hidden=true;
 }
}

async function loadCalendarActivities(){
 const card=$('#activity-feed-card');
 const list=$('#activity-feed-list');
 if(!card||!list||!current||sandboxMode||!me?.user)return;
 try{
  const data=await api(`/api/calendars/${current.id}/activities`);
  if((data.memberCount||1)<2||!(data.activities||[]).length){
   card.hidden=true;
   return;
  }
  card.hidden=false;
  list.innerHTML=data.activities.slice(0,10).map(a=>`<button type="button" class="activity-item" data-activity-event="${esc(a.event_id||'')}"><strong>${esc(a.actor_name)}</strong> ${esc(a.summary)}<small>${new Date(a.created_at).toLocaleString(locale,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small></button>`).join('');
  list.querySelectorAll('[data-activity-event]').forEach(btn=>{
   btn.onclick=()=>{
    const ev=events.find(e=>e.id===btn.dataset.activityEvent);
    if(ev){selected=ev.start.slice(0,10);month=new Date(`${selected}T12:00:00`);renderCalendar();openEvent(ev);}
   };
  });
 }catch{card.hidden=true;}
}

(function initPhase3Collaboration(){
 const section=$('#event-collab-section');
 if(section){
  section.addEventListener('click',async e=>{
   if(!activeCollabEventId)return;
   const rsvpBtn=e.target.closest('[data-rsvp-status]');
   if(rsvpBtn){
    try{
     await api(`/api/events/${activeCollabEventId}/rsvp`,'PUT',{status:rsvpBtn.dataset.rsvpStatus});
     await loadEventCollaboration(activeCollabEventId);
    }catch(err){toast(err.message);}
    return;
   }
   const reactBtn=e.target.closest('[data-react-emoji]');
   if(reactBtn){
    try{
     await api(`/api/events/${activeCollabEventId}/reactions`,'POST',{emoji:reactBtn.dataset.reactEmoji});
     await loadEventCollaboration(activeCollabEventId);
    }catch(err){toast(err.message);}
    return;
   }
   const delBtn=e.target.closest('[data-delete-comment]');
   if(delBtn){
    try{
     await api(`/api/events/${activeCollabEventId}/comments/${delBtn.dataset.deleteComment}`,'DELETE',{});
     await loadEventCollaboration(activeCollabEventId);
    }catch(err){toast(err.message);}
   }
  });
 }

 const commentForm=$('#event-comment-form');
 const commentInput=$('#event-comment-input');
 if(commentInput&&commentForm){
  commentInput.addEventListener('keydown',e=>{
   if(e.key==='Enter'){
    e.preventDefault();
    if(e.isComposing||e.keyCode===229)return;
    commentForm.requestSubmit();
   }
  });
  commentForm.addEventListener('submit',async e=>{
   e.preventDefault();
   if(!activeCollabEventId)return;
   const bodyText=commentInput.value.trim();
   if(!bodyText)return;
   const submitBtn=$('#event-comment-submit');
   if(submitBtn)submitBtn.disabled=true;
   try{
    await api(`/api/events/${activeCollabEventId}/comments`,'POST',{body:bodyText});
    commentInput.value='';
    await loadEventCollaboration(activeCollabEventId);
   }catch(err){toast(err.message);}
   finally{if(submitBtn)submitBtn.disabled=false;}
  });
 }
})();

function addPollOptionRow(defaultStart='',defaultEnd=''){
 const container=$('#poll-options-container');
 if(!container||container.children.length>=5)return;
 const row=document.createElement('div');
 row.className='poll-option-row';
 row.innerHTML=`<input type="datetime-local" data-poll-start required value="${esc(defaultStart)}"><input type="datetime-local" data-poll-end required value="${esc(defaultEnd)}"><button type="button" class="icon" data-remove-poll-opt aria-label="삭제">✕</button>`;
 row.querySelector('[data-remove-poll-opt]').onclick=()=>{
  if(container.children.length>2)row.remove();
 };
 container.appendChild(row);
}

async function loadCalendarPolls(){
 const listEl=$('#poll-list');
 if(!listEl||!current||sandboxMode)return;
 listEl.innerHTML=`<p class="small muted">${tr('불러오는 중…')}</p>`;
 try{
  const polls=await api(`/api/calendars/${current.id}/polls`);
  if(!polls.length){
   listEl.innerHTML=`<p class="small muted">${locale==='en'?'No polls yet.':'아직 생성된 투표가 없어요.'}</p>`;
   return;
  }
  listEl.innerHTML=polls.map(pl=>`
   <div class="poll-card">
    <div class="poll-card-head">
     <strong>${esc(pl.title)}</strong>
     <span class="share-status-pill ${pl.status==='OPEN'?'active':'expired'}">${pl.status==='CONFIRMED'?'확정됨':pl.status==='OPEN'?'진행중':'마감'}</span>
    </div>
    ${pl.options.map(o=>`
     <div class="poll-card-opt">
      <span>${esc(o.start_time.replace('T',' '))} ~ ${esc(o.end_time.slice(11,16))} (✓${o.yesCount} △${o.maybeCount})</span>
      ${pl.status==='OPEN'?`<button type="button" class="secondary" data-confirm-poll="${esc(pl.id)}" data-confirm-opt="${esc(o.id)}">${tr('이 시간으로 확정')}</button>`:''}
     </div>`).join('')}
    <div class="poll-card-actions">
     <button type="button" class="secondary" data-copy-poll-url="${esc(pl.url)}">링크 복사</button>
     <a href="${esc(pl.url)}" target="_blank" rel="noopener" class="secondary">투표 페이지 ↗</a>
    </div>
   </div>`).join('');
  listEl.querySelectorAll('[data-copy-poll-url]').forEach(btn=>{
   btn.onclick=()=>shareLink({title:'약속 시간 투표 · 모아 캘린더',text:'가능한 시간에 투표해 주세요!',url:btn.dataset.copyPollUrl,copiedToast:'링크를 복사했어요.'});
  });
  listEl.querySelectorAll('[data-confirm-poll]').forEach(btn=>{
   btn.onclick=async()=>{
    btn.disabled=true;
    try{
     await api(`/api/polls/${btn.dataset.confirmPoll}/confirm`,'POST',{option_id:btn.dataset.confirmOpt});
     toast(tr('약속 시간이 일정으로 확정되었어요!'));
     await loadAllSelectedEvents();
     renderCalendar();
     await loadCalendarPolls();
    }catch(err){toast(err.message);btn.disabled=false;}
   };
  });
 }catch(err){
  listEl.innerHTML=`<p class="form-error">${esc(err.message)}</p>`;
 }
}

function openPollDialog(){
 const dlg=$('#poll-dialog');
 const form=$('#poll-create-form');
 const container=$('#poll-options-container');
 if(!dlg||!form||!container||!current)return;
 form.reset();
 container.innerHTML='';
 $('#poll-error').textContent='';
 const base=selected||todayKey();
 const nextDay=shiftDate(base,1);
 addPollOptionRow(`${base}T19:00`,`${base}T21:00`);
 addPollOptionRow(`${nextDay}T19:00`,`${nextDay}T21:00`);
 dlg.showModal();
 loadCalendarPolls();
}

$('#poll-add-option-btn')?.addEventListener('click',()=>{
 const base=selected||todayKey();
 addPollOptionRow(`${base}T14:00`,`${base}T16:00`);
});
$('#poll-create-form')?.addEventListener('submit',async e=>{
 e.preventDefault();
 const errEl=$('#poll-error');
 const btn=$('#poll-submit-btn');
 errEl.textContent='';
 const rows=[...document.querySelectorAll('#poll-options-container .poll-option-row')];
 const options=rows.map(r=>({
  start_time:r.querySelector('[data-poll-start]')?.value||'',
  end_time:r.querySelector('[data-poll-end]')?.value||''
 }));
 if(btn)btn.disabled=true;
 try{
  const created=await api(`/api/calendars/${current.id}/polls`,'POST',{
   title:$('#poll-title-input').value.trim(),
   location:$('#poll-location-input').value.trim(),
   options
  });
  toast(tr('투표 링크를 만들었어요!'));
  try{await navigator.clipboard.writeText(created.url);}catch{}
  await loadCalendarPolls();
 }catch(err){
  errEl.textContent=err.message;
 }finally{
  if(btn)btn.disabled=false;
 }
});

// Phase 4: Account deletion, Password reset helper, WebCal (.ics) subscription management
async function handleDeleteAccount(){
 if(!me?.user||sandboxMode)return;
 const msg=locale==='en'
  ?'Are you sure you want to permanently delete your account? Solo calendars and all personal data will be removed and cannot be recovered.'
  :'정말로 계정을 영구 삭제할까요? 혼자 소유한 캘린더와 개인 데이터는 모두 삭제되며 복구할 수 없습니다.';
 if(!confirm(msg))return;
 try{
  await api('/api/me','DELETE',{});
  try{localStorage.removeItem('moa_cached_me');localStorage.removeItem('moa_cached_calendars');}catch{}
  connection?.close();
  toast(tr('계정이 영구 삭제되었습니다.'));
  location.href='/';
 }catch(err){
  toast(err.message);
 }
}

async function loadCalendarIcalFeedUI(calendarId,isOwner){
 const section=$('#calendar-ical-feed-section');
 const box=$('#ical-feed-box');
 const input=$('#ical-feed-url');
 const webcalLink=$('#open-webcal-feed-btn');
 const revokeBtn=$('#revoke-ical-feed-btn');
 if(!section)return;
 if(!isOwner||!calendarId){section.hidden=true;return;}
 section.hidden=false;
 try{
  const data=await api(`/api/calendars/${calendarId}/ical-feed`);
  if(data?.url){
   if(input)input.value=data.url;
   if(webcalLink)webcalLink.href=data.webcalUrl||data.url;
   if(box)box.hidden=false;
   if(revokeBtn)revokeBtn.hidden=false;
  }else{
   if(box)box.hidden=true;
   if(revokeBtn)revokeBtn.hidden=true;
  }
 }catch{
  if(box)box.hidden=true;
 }
}

$('#rotate-ical-feed-btn')?.addEventListener('click',async()=>{
 if(!managedCalendar||managedCalendar.role!=='owner')return;
 const btn=$('#rotate-ical-feed-btn');
 btn.disabled=true;
 try{
  const data=await api(`/api/calendars/${managedCalendar.id}/ical-feed`,'POST',{});
  if($('#ical-feed-url'))$('#ical-feed-url').value=data.url;
  if($('#open-webcal-feed-btn'))$('#open-webcal-feed-btn').href=data.webcalUrl||data.url;
  if($('#ical-feed-box'))$('#ical-feed-box').hidden=false;
  if($('#revoke-ical-feed-btn'))$('#revoke-ical-feed-btn').hidden=false;
  toast(tr('구독 주소를 발급했어요.'));
 }catch(err){toast(err.message);}
 finally{btn.disabled=false;}
});

$('#copy-ical-feed-btn')?.addEventListener('click',()=>{
 const url=$('#ical-feed-url')?.value;
 shareLink({title:'모아 캘린더 구독 주소 (.ics)',text:'외부 캘린더 앱에서 구독할 수 있는 주소예요.',url,fallbackInput:$('#ical-feed-url'),copiedToast:'링크를 복사했어요.'});
});

$('#revoke-ical-feed-btn')?.addEventListener('click',async()=>{
 if(!managedCalendar||managedCalendar.role!=='owner')return;
 try{
  await api(`/api/calendars/${managedCalendar.id}/ical-feed`,'DELETE',{});
  if($('#ical-feed-box'))$('#ical-feed-box').hidden=true;
  if($('#revoke-ical-feed-btn'))$('#revoke-ical-feed-btn').hidden=true;
  toast(tr('구독 주소를 해제했어요.'));
 }catch(err){toast(err.message);}
});

// Hook iCal feed loading whenever calendar details are opened
document.addEventListener('click',e=>{
 const manageBtn=e.target.closest('[data-manage-cal],[data-profile-calendar]');
 if(manageBtn){
  setTimeout(()=>{
   if(managedCalendar)loadCalendarIcalFeedUI(managedCalendar.id,managedCalendar.role==='owner');
  },120);
 }
});

