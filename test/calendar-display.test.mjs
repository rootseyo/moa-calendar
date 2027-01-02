import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {assigneeCopy} from '../public/translations.js';

const source=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('mobile profile waits for the current user before rendering',()=>{
 const profile=source.slice(source.indexOf('function renderMobileProfile(){'),source.indexOf('function ',source.indexOf('function renderMobileProfile(){')+10));
 const context=vm.createContext({me:{providers:{}},$:()=>{throw new Error('profile elements should not be accessed');}});
 vm.runInContext(profile,context);
 assert.doesNotThrow(()=>context.renderMobileProfile());
});
test('startup restores cached calendar preferences after initializing state',()=>{
 const startup=source.slice(source.indexOf('const $ ='),source.indexOf('async function api('));
 const calendars=[{id:'a',slug:'family'},{id:'b',slug:'work'}];
 for(const scenario of [
  {saved:{},path:'/',expected:[],color:'sage'},
  {saved:{moa_cached_calendars:JSON.stringify(calendars),moa_calendar_colors:'{"a":"blue"}',moa_selected_calendars:'["a","removed"]'},path:'/family',expected:['a'],current:'a',color:'blue'},
  {saved:{moa_cached_calendars:JSON.stringify(calendars)},path:'/',expected:['a','b'],current:'b',color:'sage'},
  {saved:{moa_cached_calendars:JSON.stringify(calendars),moa_calendar_colors:'invalid',moa_selected_calendars:'[]'},path:'/',expected:[],current:'b',color:'sage'},
 ]){
  const context=vm.createContext({document:{querySelector:()=>null},window:{matchMedia:()=>({addEventListener(){}})},localStorage:{getItem:key=>scenario.saved[key]??null},sessionStorage:{getItem:()=> 'b'},location:{pathname:scenario.path},getSavedWeatherLocation:()=>null,locale:'ko',assigneeCopy,startUsageClicks(){}});
  vm.runInContext(startup,context);
  assert.deepEqual(Array.from(vm.runInContext('selectedCalendarIds',context)),scenario.expected);
  assert.equal(vm.runInContext('current?.id',context),scenario.current);
  assert.equal(context.getCalendarColor({id:'a'}),scenario.color);
 }
});

test('entrypoint and app use the same locale module URL',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const locale=readFileSync(new URL('../public/locale.js',import.meta.url),'utf8');
 const entry=html.match(/src="\/(locale\.js\?v=[^"]+)"/)[1];
 assert.ok(source.includes(`'./${entry}'`));
 const version=entry.split('?v=')[1];
 assert.ok(locale.includes(`/app.js?v=${version}`));
 assert.ok(locale.includes(`/app.en.js?v=${version}`));
});

test('mobile search opens with focus and closes with cleared results',()=>{
 const render=source.slice(source.indexOf('function setMobileSearchOpen('),source.indexOf('function renderEventSearch('));
 let open=false,expanded='false',focused=false,cleared=false;
 const input={value:'회의',focus(){focused=true;},blur(){focused=false;}};
 const controls={'#calendar-search':{classList:{toggle(name,value){assert.equal(name,'is-open');open=value;}}},'#mobile-search-trigger':{setAttribute(name,value){assert.equal(name,'aria-expanded');expanded=value;}},'#event-search':input};
 const context=vm.createContext({$:s=>controls[s],renderEventSearch(){cleared=input.value==='';}});
 vm.runInContext(render,context);
 context.setMobileSearchOpen(true);
 assert.equal(open,true);assert.equal(expanded,'true');assert.equal(focused,true);
 context.setMobileSearchOpen(false);
 assert.equal(open,false);assert.equal(expanded,'false');assert.equal(focused,false);assert.equal(cleared,true);
});
test('right panel agenda shows event titles, times and optional todo controls',()=>{
 const render=source.slice(source.indexOf('function agendaTimeLabel('),source.indexOf('function renderSelectedDate('));
 const context=vm.createContext({esc:s=>String(s),renderTodoCheck:e=>e.is_todo?'<span data-todo-check="event"></span>':'',locale:'ko',shiftDate:(key,days)=>new Date(Date.parse(key)+days*864e5).toISOString().slice(0,10)});
 for(const name of ['formatKoreanTime','getEventRange']){const at=source.indexOf(`function ${name}(`);vm.runInContext(source.slice(at,source.indexOf('\n}',at)+2),context);}
 vm.runInContext(render,context);
 const trip={id:'trip',title:'여행',start:'2026-12-29T09:00',end:'2026-12-31T18:30'};
 assert.equal(context.agendaTimeLabel(trip,'2026-12-29'),'오전9시');
 assert.equal(context.agendaTimeLabel(trip,'2026-12-30'),'하루 종일');
 assert.equal(context.agendaTimeLabel(trip,'2026-12-31'),'~ 오후6시30분');
 assert.equal(context.agendaTimeLabel({...trip,end:'2026-12-31T00:00'},'2026-12-30'),'하루 종일');
 assert.equal(context.agendaTimeLabel({all_day:true,start:'2026-12-29T00:00',end:'2026-12-30T00:00'},'2026-12-29'),'하루 종일');
 assert.equal(context.agendaTimeLabel({all_day:true,is_todo:true,start:'2026-12-29T00:00',end:'2026-12-30T00:00'},'2026-12-29'),'');
 for(const is_todo of [false,true]){
  const html=context.renderAgendaItem({id:'event',title:'회의 일정',category:'업무 분류',notes:'비공개 메모',start:'2026-10-15T09:00',end:'2026-10-15T10:00',is_todo});
  assert.match(html,/<strong>회의 일정<\/strong>/);
  assert.match(html,/<small class="agenda-item-time">오전9시<\/small>/);
  assert.doesNotMatch(html,/업무 분류|비공개 메모|agenda-category/);
  assert.equal(html.includes('data-todo-check'),is_todo);
 }
});
test('calendar list renders provider marks inside color buttons for desktop and mobile',()=>{
 const render=source.slice(source.indexOf('function renderCalendarListItems('),source.indexOf('function attachCalendarInteractions('));
 const context=vm.createContext({calendars:[{id:'apple',name:'iCloud - 가족',is_icloud:true},{id:'google',name:'Google',is_google:true},{id:'plain',name:'모아'}],current:null,selectedCalendarIds:new Set(),getCalendarColor:()=> 'blue',esc:s=>String(s)});
 vm.runInContext(render,context);
 for(const mobile of [false,true]){
  const html=context.renderCalendarListItems(mobile);
  assert.match(html,/<button[^>]*data-color-cal-id="apple"[^>]*><svg class="calendar-provider-mark"/);
  assert.match(html,/<button[^>]*data-color-cal-id="google"[^>]*><span class="calendar-provider-mark"[^>]*>G<\/span>/);
  assert.doesNotMatch(html,/icloud-cal-pill|google-cal-pill/);
 }
});
test('event cards omit calendar prefixes while preserving categories and todo controls',()=>{
 const render=source.slice(source.indexOf('function renderEventPill('),source.indexOf('function attachEventInteractions('));
 const context=vm.createContext({selectedEvent:null,selectedCalendarIds:new Set(['a','b']),esc:s=>String(s),formatKoreanTime:()=> '오후1시',renderTodoCheck:()=>'<span data-todo-check="event"></span>'});
 vm.runInContext(render,context);
 const event={id:'event',calendar_name:'PRIVATE CALENDAR PREFIX',title:'약속 제목',category:'분류',color:'blue',is_todo:true,start:'2026-10-14T13:00',end:'2026-10-14T14:00'};
 for(const html of [context.renderEventPill(event,true),context.renderEventPill(event,false),context.renderDayEventCard(event),context.renderDayEventCard(event,true)]){
  assert.doesNotMatch(html,/PRIVATE CALENDAR PREFIX/);
  assert.match(html,/약속 제목/);
  assert.match(html,/data-todo-check/);
 }
 assert.match(context.renderDayEventCard(event),/분류/);
});

test('iCloud refresh selects new calendars and preserves intentionally hidden existing calendars',async()=>{
 const refresh=source.slice(source.indexOf('async function refreshICloudCalendars('),source.indexOf('async function loadCalendarIntegrations('));
 let saved=0;
 const context=vm.createContext({calendars:[{id:'shown'},{id:'hidden'}],selectedCalendarIds:new Set(['shown']),api:async()=>[{id:'shown'},{id:'hidden'},{id:'new'}],saveSelectedCalendars:()=>saved++});
 vm.runInContext(refresh,context);
 await context.refreshICloudCalendars();
 assert.deepEqual([...context.selectedCalendarIds],['shown','new']);
 assert.equal(saved,1);
 await context.refreshICloudCalendars();
 assert.equal(saved,1);
});

test('event editor allows calendar moves and copies read-only Google events into the first editable calendar',()=>{
 const helpers=source.slice(source.indexOf('function calendarIsReadOnly('),source.indexOf('function renderCalendarMetaChips('));
 const editor=source.slice(source.indexOf('function openEvent('),source.indexOf("$('#event-dialog').addEventListener('click'"));
 const fields=['title','start','end','all_day','is_todo','reminder_enabled','reminder_minutes','color','category','notes','calendar_id'].map(name=>({name,tagName:name==='calendar_id'?'SELECT':'INPUT',value:'',disabled:false,checked:false,focus(){}}));
 for(const field of [...fields])fields[field.name]=field;
 const error={textContent:''},submit={hidden:false},form={elements:fields,reset(){},querySelector:s=>s==='[type=submit]'?submit:error};
 const dialog={style:{},showModal(){},scrollTop:100};
 const controls={'#event-form':form,'#event-dialog':dialog,'#event-calendar-select':fields.calendar_id,'#event-calendar-select-label':{},'#event-sync-status':{},'#copy-event':{},'#event-repeat-options':{},'#event-heading':{},'#delete-event':{},'#event-assignee-label':{},'#event-assignee-retry':{}};
 let money;
 const google={id:'google',name:'Google',role:'owner',read_only:true};
 const regular={id:'regular',name:'기본',role:'editor',read_only:false};
 const apple={id:'apple',name:'iCloud',role:'owner',read_only:false};
 const context=vm.createContext({$ : s=>controls[s],current:google,calendars:[google,regular,apple],selected:'2026-10-14',esc:s=>String(s),updateEventDateInputs(){},updateRepeatPreview(){},shiftDate:d=>d,mobileCalendar:{matches:true},isAssigneeView:()=>false,loadEventAssignees(){},laneCopy:assigneeCopy.ko,moneyField:{set:value=>{money=value;}}});
 vm.runInContext(helpers+editor,context);
 const event={id:'event',calendar_id:'apple',title:'약속',start:'2026-10-14T09:00',end:'2026-10-14T10:00',notes:'보존 메모'};
 context.openEvent(event);
 assert.equal(fields.calendar_id.value,'apple');assert.equal(fields.calendar_id.disabled,false);assert.equal(submit.hidden,false);
 context.openEvent({...event,calendar_id:'google'});
 assert.equal(fields.title.disabled,true);assert.equal(submit.hidden,true);assert.equal(controls['#copy-event'].hidden,false);
 context.openEvent({...event,calendar_id:'google'},null,null,true);
 assert.equal(fields.calendar_id.value,'regular');assert.equal(fields.title.disabled,false);assert.equal(fields.notes.value,'보존 메모');assert.equal(context.editing,null);
 const paid={...event,money:{kind:'income',amount:1000,settled:true}};
 context.openEvent(paid);assert.equal(money.settled,true);
 context.openEvent(paid,null,null,true);assert.deepEqual({...money},{kind:'income',amount:1000,settled:false});
 context.openEvent(null);assert.equal(money,null);
 assert.equal(fields.calendar_id.value,'regular');
 assert.equal(dialog.scrollTop,0);
});

test('today date badges preserve high-contrast white text and harmonize with Saturday blue series',()=>{
 const styleCss=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
 // Saturday and holiday rules must exclude .is-today so date numbers are never rendered in low-contrast text on today
 assert.match(styleCss,/\.day\.is-saturday \.day-number:not\(\.is-today\)/);
 assert.match(styleCss,/\.day:nth-child\(7n\) \.day-number:not\(\.is-today\)/);
 assert.match(styleCss,/\.week-col\.is-saturday \.week-col-header \.day-num:not\(\.is-today\)/);
 assert.match(styleCss,/\.day\.is-holiday \.day-number:not\(\.is-today\)/);
 assert.match(styleCss,/\.week-col\.is-holiday \.week-col-header \.day-num:not\(\.is-today\)/);

 // Saturday today badge has Saturday blue background with white bold text
 assert.match(styleCss,/\.day\.is-saturday \.day-number\.is-today[^}]*background:\s*#2563eb !important/);
 assert.match(styleCss,/\.day\.is-saturday \.day-number\.is-today[^}]*color:\s*#ffffff !important/);
 assert.match(styleCss,/\.day\.is-saturday \.day-number\.is-today[^}]*font-weight:\s*700 !important/);

 // Weekday today badge: green background with the theme's on-green text (white in light, near-black in dark — both ≥ 4.5:1)
 assert.match(styleCss,/\.day-number\.is-today,\s*\.week-col-header \.day-num\.is-today[^}]*background:\s*var\(--green\) !important/);
 assert.match(styleCss,/\.day-number\.is-today,\s*\.week-col-header \.day-num\.is-today[^}]*color:\s*var\(--on-primary\) !important/);
});

test('monthly notes section and orange indicator dot on calendar header',()=>{
 const styleCss=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
 assert.match(source,/openWikiPage\(curMonthKey\)/);
 assert.match(source,/monthNoteMarker/);

 const markerFunc=source.slice(source.indexOf('function monthNoteMarker('),source.indexOf('async function loadMonthNotes('));
 const context=vm.createContext({monthNotes:new Map()});
 vm.runInContext(markerFunc,context);

 // When no note exists
 assert.equal(context.monthNoteMarker('2026-10'),'');

 // When note exists but only whitespace
 context.monthNotes.set('2026-10',{content:'   '});
 assert.equal(context.monthNoteMarker('2026-10'),'');

 // When note has content
 context.monthNotes.set('2026-10',{content:'10월 공유 사항'});
 const markerHtml=context.monthNoteMarker('2026-10');
 assert.match(markerHtml,/class="month-note-dot"/);
 assert.match(markerHtml,/aria-label="월 메모 있음"/);

 // Check CSS styling for orange dot and month title
 assert.match(styleCss,/\.month-note-dot\{[^}]*background:\s*#f97316/);
 assert.match(styleCss,/#month-title\{[^}]*cursor:\s*pointer/);
});

test('Wiki sits below Task Board and replaces both panel note editors',()=>{
 assert.ok(source.indexOf('data-workspace-mode="wiki"') > source.indexOf('data-workspace-mode="board"'));
 assert.match(source,/id="wiki-view"/);
 assert.match(source,/openWikiPage\(selected\)/);
 assert.doesNotMatch(source,/id="(?:month|date|general)-note-input"/);
});

test('month view puts multi-day events below single-day events without hiding them',()=>{
 const helpers=source.slice(source.indexOf('function dayEvents('),source.indexOf('const dateLabel='));
 const context=vm.createContext({events:[],compareEventsBySortOrder:(a,b)=>a.start.localeCompare(b.start),dateKey:d=>d.toISOString().slice(0,10)});
 vm.runInContext(helpers,context);
 const weekKeys=['2026-11-08','2026-11-09','2026-11-10','2026-11-11','2026-11-12','2026-11-13','2026-11-14'];
 const trip={id:'trip',start:'2026-11-09T09:00',end:'2026-11-11T18:00'};
 const single=(id,hour)=>({id,start:`2026-11-10T${hour}:00`,end:`2026-11-10T${hour}:30`});
 const ids=(events,visible)=>Array.from(context.allocateWeekSlots(weekKeys,events,visible),day=>Array.from(day,e=>e?.id??null));

 const roomy=ids([trip,single('a','10'),single('b','11')],3);
 assert.deepEqual(roomy[2],['a','b','trip']);
 assert.deepEqual(roomy[1],[null,null,'trip']);

 // A crowded day keeps the bar on the last visible row; the rest go behind "+N".
 const crowded=ids([trip,single('a','10'),single('b','11'),single('c','12')],2);
 assert.deepEqual(crowded[2],['a','trip','b','c']);
 assert.deepEqual(crowded[3],[null,'trip']);
});

test('overlapping multi-day events maintain consistent horizontal slot alignment across days in month view',()=>{
 const helpers=source.slice(source.indexOf('function dayEvents('),source.indexOf('const dateLabel='));
 const pillFunc=source.slice(source.indexOf('function renderEventPill('),source.indexOf('function renderDayEventCard('));
 const context=vm.createContext({
  events:[],
  selectedEvent:null,
  esc:s=>String(s),
  formatKoreanTime:()=>'',
  renderTodoCheck:()=>'',
  dateKey:d=>d.toISOString().slice(0,10)
 });
 vm.runInContext(helpers+pillFunc,context);

 const weekKeys=['2026-11-08','2026-11-09','2026-11-10','2026-11-11','2026-11-12','2026-11-13','2026-11-14'];
 // Event 1: Mon(col 1) ~ Wed(col 3)
 // Event 2: Wed(col 3) ~ Fri(col 5)
 const ev1={id:'ev1',title:'일정 1',start:'2026-11-09T09:00',end:'2026-11-11T18:00',color:'sage'};
 const ev2={id:'ev2',title:'일정 2',start:'2026-11-11T09:00',end:'2026-11-13T18:00',color:'blue'};

 const slots=context.allocateWeekSlots(weekKeys,[ev1,ev2]);

 // Wed (col 3): ev1 in slot 0, ev2 in slot 1
 assert.equal(slots[3][0]?.id,'ev1');
 assert.equal(slots[3][1]?.id,'ev2');

 // Thu (col 4): slot 0 is null (spacer), ev2 stays in slot 1!
 assert.equal(slots[4][0],null);
 assert.equal(slots[4][1]?.id,'ev2');

 // Fri (col 5): slot 0 is null (spacer), ev2 stays in slot 1!
 assert.equal(slots[5][0],null);
 assert.equal(slots[5][1]?.id,'ev2');

 // Verify renderEventPill segments and continuity classes
 const wedPill=context.renderEventPill(ev2,true,'2026-11-11',{col:3});
 const thuPill=context.renderEventPill(ev2,true,'2026-11-12',{col:4});
 const friPill=context.renderEventPill(ev2,true,'2026-11-13',{col:5});

 assert.match(wedPill,/segment-start/);
 assert.match(wedPill,/일정 2/);
 assert.match(thuPill,/segment-middle/);
 assert.match(friPill,/segment-end/);

 // Across week boundary: Sun (col 0) displays title and week-row-start
 const crossWeekEv={id:'ev3',title:'연속 일정',start:'2026-11-07T09:00',end:'2026-11-09T18:00',color:'peach'};
 const sunPill=context.renderEventPill(crossWeekEv,true,'2026-11-08',{col:0});
 assert.match(sunPill,/week-row-start/);
 assert.match(sunPill,/연속 일정/);
});

test('extended month view breaks onto a new row with a next-month divider, including Saturday-to-Sunday transitions',()=>{
 const helpers=source.slice(source.indexOf('function dayEvents('),source.indexOf('const dateLabel='));
 const renderMonth=source.slice(source.indexOf('function visibleDaySlots('),source.indexOf('function isAssigneeView('));
 const pillFunc=source.slice(source.indexOf('function renderEventPill('),source.indexOf('function renderDayEventCard('));
 const makeContext=({year,monthIndex,extended=true,events=[]})=>{
  const calEl={innerHTML:''};
  const context=vm.createContext({
   $:s=>s==='#calendar'?calEl:null,
   month:new Date(year,monthIndex,1),
   selected:`${year}-${String(monthIndex+1).padStart(2,'0')}-01`,
   locale:'ko',
   dayNames:['일','월','화','수','목','금','토'],
   events,
   selectedEvent:null,
   lastMonthLayoutKey:'',
   esc:s=>String(s),
   dateKey:d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`,
   todayKey:()=>'2026-12-11',
   getHoliday:()=>null,
   noteDateMarker:()=>'',
   renderWeatherBadge:()=>'',
   renderLunarLabel:()=>'',
   formatKoreanTime:()=>'',
   renderTodoCheck:()=>'',
   compareEventsBySortOrder:()=>0,
   monthGridLayout:()=>extended
    ?{weeks:11,currentWeeks:0,nextWeeks:0,extended:true,visibleCount:3,rowMin:100}
    :{weeks:6,currentWeeks:6,nextWeeks:0,extended:false,visibleCount:2,rowMin:null},
  });
  vm.runInContext(helpers+renderMonth+pillFunc,context);
  return {context,calEl};
 };

 // 1. Mid-week boundary: Dec 2026 (ends Thu 12/31) -> Jan 2027 (starts Fri 1/1)
 const crossMonthEv={id:'ny',title:'연말연시',start:'2026-12-30T09:00',end:'2027-01-02T18:00',color:'blue'};
 const dec=makeContext({year:2026,monthIndex:11,extended:true,events:[crossMonthEv]});
 dec.context.renderMonthView();
 const decHtml=dec.calEl.innerHTML;
 assert.match(decHtml,/<div class="month-divider"[^>]*><span class="month-divider-label">1월<\/span><\/div>/);
 const [beforeDivider,afterDivider]=decHtml.split(/<div class="month-divider"[^>]*>.*?<\/div>/);
 assert.ok(beforeDivider.includes('data-date-cell="2026-12-31"'));
 assert.ok(!beforeDivider.includes('data-date-cell="2027-01-01"'));
 assert.ok(afterDivider.includes('data-date-cell="2027-01-01"'));
 assert.ok(!afterDivider.includes('data-date-cell="2026-12-31"'));
 // 2 trailing pad cells after Thu Dec 31 + 5 leading pad cells before Fri Jan 1 (first leading pad shows big "1")
 assert.equal((beforeDivider.match(/class="day outside day-pad\b/g)||[]).length,2);
 assert.equal((afterDivider.match(/class="day outside day-pad\b/g)||[]).length,5);
 assert.match(afterDivider,/<div class="day outside day-pad day-pad-month" aria-hidden="true"><span class="month-big-number">1<\/span><\/div>/);
 // Cross-month multi-day event cleanly closes on Dec 31 and restarts with title on Jan 1
 const dec31Cell=beforeDivider.slice(beforeDivider.indexOf('data-date-cell="2026-12-31"'));
 assert.match(dec31Cell,/week-row-end/);
 const jan1Cell=afterDivider.slice(afterDivider.indexOf('data-date-cell="2027-01-01"'),afterDivider.indexOf('data-date-cell="2027-01-02"'));
 assert.match(jan1Cell,/week-row-start/);
 assert.match(jan1Cell,/연말연시/);

 // 2. Saturday-to-Sunday boundary: Oct 2026 (ends Sat 10/31) -> Nov 2026 (starts Sun 11/1)
 const oct=makeContext({year:2026,monthIndex:9,extended:true});
 oct.context.renderMonthView();
 const octHtml=oct.calEl.innerHTML;
 assert.match(octHtml,/<div class="month-divider"[^>]*><span class="month-divider-label">11월<\/span><\/div>/);
 assert.equal((octHtml.match(/day-pad/g)||[]).length,0);
 assert.match(octHtml,/has-month-watermark[^"]*" data-date-cell="2026-11-01"[^>]*>\s*<span class="month-big-number is-watermark" aria-hidden="true">11<\/span>/);

 // 3. Non-extended (mobile) view stays a single grid without a divider
 const mobile=makeContext({year:2026,monthIndex:11,extended:false});
 mobile.context.renderMonthView();
 assert.doesNotMatch(mobile.calEl.innerHTML,/month-divider/);
});

test('a multi-day title spans the days its bar covers in that week',()=>{
 const render=source.slice(source.indexOf('function renderEventPill('),source.indexOf('function attachEventInteractions('));
 const context=vm.createContext({selectedEvent:null,esc:s=>String(s),formatKoreanTime:()=>'',renderTodoCheck:()=>'',shiftDate:(key,days)=>new Date(Date.parse(key)+days*864e5).toISOString().slice(0,10),getEventRange:e=>({startKey:e.start.slice(0,10),endKey:e.end.slice(0,10),multiDay:e.start.slice(0,10)!==e.end.slice(0,10)})});
 vm.runInContext(render,context);
 const event={id:'e',title:'공구',color:'blue',all_day:true,start:'2026-12-10T00:00',end:'2026-12-15T10:00'};
 const days=(key,meta)=>Number(context.renderEventPill(event,true,key,meta).match(/--bar-days:(\d)/)?.[1]||0);
 assert.equal(days('2026-12-10',{col:4,rowSpan:3}),3);
 assert.equal(days('2026-12-11',{col:5,rowSpan:2}),0);
 assert.equal(days('2026-12-13',{col:0,rowStart:true,rowSpan:7}),3);
 assert.equal(days('2026-12-10',{col:4,rowSpan:2}),2);
});

test('existing events open as a summary and new or copied events open the form',()=>{
 assert.match(source,/setEventDialogMode\(editing\?'view':'edit'\)/);
 const styleCss=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
 assert.match(styleCss,/#event-dialog\[data-mode=view\] #event-form>:not\(\.dialog-heading\)\{display:none\}/);
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 assert.ok(html.indexOf('id="event-view"')<html.indexOf('id="event-collab-section"'));
});

test('the month grid shows as many events as the screen height allows',()=>{
 const helpers=source.slice(source.indexOf('function getEventRange('),source.indexOf('const dateLabel=d=>'));
 const fitting=source.slice(source.indexOf('function visibleDaySlots('),source.indexOf('function renderMonthView('));
 const sizes=source.slice(source.indexOf('const MONTH_ROWS='),source.indexOf('// Desktop month grid runs'));
 const context=vm.createContext({compareEventsBySortOrder:()=>0,shiftDate:(key,days)=>new Date(Date.parse(key)+days*864e5).toISOString().slice(0,10),monthSections:[]});
 vm.runInContext(helpers+sizes+fitting+';this.sizes=MONTH_ROWS;this.fit=fitMonthRows;',context);
 // Five January 2027 weeks; `busy` maps a date to its number of events.
 const month=busy=>Array.from({length:5},(_,w)=>{
  const keys=Array.from({length:7},(_,d)=>new Date(Date.UTC(2027,0,3+w*7+d)).toISOString().slice(0,10));
  const events=keys.flatMap(key=>Array.from({length:busy[key]||0},(_,i)=>({id:key+i,start:key+'T09:00',end:key+'T10:00'})));
  return {keys,events,totals:keys.map(key=>busy[key]||0),hasDetail:false,inMonth:true};
 });
 const fit=(weeks,size,available)=>{const {count,rowMin}=context.fit(weeks,{...context.sizes[size],available});return [count,rowMin];};
 const oneBusyDay=month({'2027-01-13':9});
 // 41 for the date, 24 per event, 21 for "+N"; the other weeks keep 100 each.
 assert.deepEqual(fit(oneBusyDay,'desktop',400+41+9*24),[12,100],'everything fits');
 assert.deepEqual(fit(oneBusyDay,'desktop',4*72+41+9*24),[12,72],'everything fits once quiet weeks shrink');
 // Quiet weeks shrink only when that shows more.
 assert.deepEqual(fit(oneBusyDay,'desktop',4*72+41+5*24+21),[5,72]);
 assert.deepEqual(fit(oneBusyDay,'desktop',300),[2,100],'a short screen keeps the old count');
 assert.deepEqual(fit(oneBusyDay,'phone',4*64+32+4*20+24),[4,64]);
 assert.deepEqual(fit(oneBusyDay,'phone',0),[2,64]);
 // A week that belongs wholly to another month may fall below the screen.
 const trailing=month({'2027-01-13':4});trailing[4].inMonth=false;
 assert.deepEqual(fit(trailing,'phone',3*64+32+4*20),[12,64]);
 // The phone holiday line takes room too.
 const holiday=month({'2027-01-13':4});holiday[1].hasDetail=true;
 assert.deepEqual(fit(holiday,'phone',4*64+32+14+4*20),[12,64]);
 assert.notEqual(fit(holiday,'phone',4*64+32+4*20)[0],12);
 const css=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
 assert.match(css,/grid-auto-rows:minmax\(var\(--month-row-min,96px\),auto\)/,'weeks may differ in height');
});
