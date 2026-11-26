// A page stays plain text in the existing versioned date/month note store.
export function parseWikiLine(raw) {
  let text = raw;
  let kind = 'text', checked = false;
  const prefix = /^(?:(?:- )?\[([ xX]?)\]|(h[1-3]\.|#{1,3})(?=\s|$)|(-)(?=\s|$)) ?/.exec(text);
  if (prefix) {
    kind = prefix[1] !== undefined ? 'task' : prefix[3] ? 'bullet' :
      'h' + (prefix[2][0] === '#' ? prefix[2].length : prefix[2][1]);
    checked = prefix[1]?.toLowerCase() === 'x';
    text = text.slice(prefix[0].length);
  }
  const parts = [];
  const token = /\/\/\[(\d{4}-\d{2}-\d{2})\]|(?<!\S)\/\/(\d{4}-\d{2}-\d{2})(?!\S)|@\[([^\]\s]*)\]\(([^()\s]+)\)|\[([ xX]?)\]/g;
  let start = 0;
  for (const match of text.matchAll(token)) {
    const [, date, oldDate, name, id, checkbox] = match;
    let part;
    if (date || oldDate) part = {date: date || oldDate};
    else if (checkbox !== undefined) part = {checkbox:checkbox.toLowerCase() === 'x'};
    else {
      try { part = {member:{name:decodeURIComponent(name), id:decodeURIComponent(id)}}; }
      catch { continue; }
    }
    parts.push(text.slice(start, match.index), part);
    start = match.index + match[0].length;
  }
  parts.push(text.slice(start));
  return {kind, checked, parts};
}

export function writeWikiLine({kind, checked, parts}) {
  const prefix = kind === 'task' ? (checked ? '[x] ' : '[] ') :
    kind === 'bullet' ? '- ' : /^h[1-3]$/.test(kind) ? kind + '. ' : '';
  const encode = s => encodeURIComponent(s).replace(/[()]/g, ch => ch === '(' ? '%28' : '%29');
  return prefix + parts.map(part => {
    if (typeof part === 'string') return part;
    if (part.date) return '//[' + part.date + ']';
    if ('checkbox' in part) return part.checkbox ? '[x]' : '[]';
    return '@[' + encode(part.member.name) + '](' + encode(part.member.id) + ')';
  }).join('');
}

function localDateKey(date) {
  return [date.getFullYear(), date.getMonth()+1, date.getDate()]
    .map((value, index) => String(value).padStart(index ? 2 : 4,'0')).join('-');
}

export function normalizeWikiDate(value) {
  const match = /^(\d{4})(\d{2})(\d{2})$|^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(value.trim());
  if (!match) return '';
  const [year, month, day] = (match[1] ? match.slice(1,4) : match.slice(4)).map(Number);
  const key = [year,month,day].map((part,i) => String(part).padStart(i ? 2 : 4,'0')).join('-');
  return year > 0 && localDateKey(new Date(key+'T12:00:00')) === key ? key : '';
}

export function createWiki({locale, esc, getCalendar, getUser, pages, defaultDate, members, save, reload}) {
  const t = (ko, en, ja) => locale === 'ja' ? ja : locale === 'en' ? en : ko;
  const drafts = new Map(), selections = new Map();
  let root, calendar, key, view = 'page', mine = false, editorStamp, editorNode;
  const pageId = () => calendar + '/' + key;
  const stored = () => pages().get(key) || {content:'', version:0};
  const source = () => drafts.get(pageId()) || stored();
  const writable = () => getCalendar()?.role !== 'viewer';
  const el = selector => root.querySelector(selector);

  function open(page, line) {
    if (!page) return;
    key = page;
    selections.set(calendar, page);
    view = 'page';
    render(root);
    if (line !== undefined) {
      const field = fields(line)[0];
      field?.focus();
      field?.scrollIntoView({block:'nearest'});
    }
  }

  function render(node) {
    root = node;
    const cal = getCalendar();
    if (!cal) {
      root.textContent = t('Wiki를 열려면 캘린더를 선택하세요.', 'Select a calendar to open Wiki.', 'カレンダーを選択してWikiを開いてください。');
      calendar = null;
      return;
    }
    if (calendar !== cal.id) {
      calendar = cal.id;
      key = selections.get(calendar) || defaultDate();
      view = 'page';
    }
    if (!writable()) {
      for (const id of drafts.keys()) if (id.startsWith(calendar + '/')) drafts.delete(id);
    }
    if (!el('.wiki-body')) {
      root.innerHTML = `<header class="wiki-header"><h2>Wiki</h2><span class="task-board-cal-pill"></span></header>
        <nav class="wiki-tabs"><button data-tab="page">${t('노트','Notes', 'ノート')}</button><button data-tab="todo">To Do List</button></nav>
        <div class="wiki-body"></div>`;
      root.querySelectorAll('[data-tab]').forEach(btn => btn.onclick = () => {
        view = btn.dataset.tab;
        render(root);
      });
    }
    el('.task-board-cal-pill').textContent = cal.name;
    root.querySelectorAll('[data-tab]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.tab === view)));
    if (view === 'todo') {
      editorNode = null;
      renderTasks();
      return;
    }
    const data = source();
    const body = el('.wiki-body');
    const stamp = JSON.stringify([calendar, key, data.content, data.version, !!data.saving, writable()]);
    if (editorNode !== body || editorStamp !== stamp) {
      editorNode = body;
      body.innerHTML = `<div class="wiki-controls">
        <select class="wiki-scope" aria-label="${t('노트 종류','Note type', 'ノートの種類')}"><option value="day">${t('날짜 노트','Daily note', '日別ノート')}</option><option value="month">${t('월 노트','Monthly note', '月別ノート')}</option></select>
        <input class="wiki-period" aria-label="${t('노트 날짜','Note date', 'ノートの日付')}" type="${key.length === 7 ? 'month' : 'date'}" value="${esc(key)}">
        <select class="wiki-index" aria-label="${t('노트 목록','Note index', 'ノート一覧')}"></select></div>
        <h3>${esc(key)}</h3>
        ${writable() ? `<p class="wiki-hint">${t('[] 체크박스 · // 날짜 · @ 담당자 · - 목록 · h1. 제목','[] checkbox · // date · @ assignee · - bullet · h1. heading', '[] チェックボックス · // 日付 · @ 担当者 · - リスト · h1. 見出し')}</p>` : ''}
        <div class="wiki-editor"></div><div class="wiki-footer"><span class="wiki-status" role="status"></span>
        <button class="secondary wiki-cancel">${t('취소','Cancel', 'キャンセル')}</button><button class="primary wiki-save">${t('저장','Save', '保存')}</button></div>`;
      el('.wiki-scope').value = key.length === 7 ? 'month' : 'day';
      el('.wiki-scope').onchange = e => open(e.target.value === 'month' ? key.slice(0,7) : key + '-01');
      el('.wiki-period').onchange = e => { if (e.target.value && e.target.validity.valid) open(e.target.value); };
      el('.wiki-index').onchange = e => open(e.target.value);
      el('.wiki-cancel').onclick = () => { drafts.delete(pageId()); editorStamp = null; render(root); };
      el('.wiki-save').onclick = savePage;
      drawRows();
      editorStamp = stamp;
    }
    const keys = new Set([...pages()].filter(([,p]) => p.content).map(([k]) => k));
    for (const id of drafts.keys()) if (id.startsWith(calendar + '/')) keys.add(id.slice(calendar.length + 1));
    const options = '<option value="">' + t('노트 목록', 'Note index', 'ノート一覧') + '</option>' +
      [...keys].sort().reverse().map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join('');
    if (el('.wiki-index').innerHTML !== options) el('.wiki-index').innerHTML = options;
    status();
  }

  function status() {
    const draft = drafts.get(pageId());
    el('.wiki-save').hidden = el('.wiki-cancel').hidden = !draft || !writable();
    el('.wiki-save').disabled = !!draft?.saving || (draft?.content.length || 0) > 5000;
    el('.wiki-cancel').disabled = !!draft?.saving;
    el('.wiki-status').textContent = draft?.error || (draft ? (draft.saving ? t('저장 중…','Saving…', '保存中…') :
      t('저장 전','Unsaved', '未保存') + ' · ' + draft.content.length + ' / 5,000') : (writable() ? '' : t('보기 전용','Read only', '閲覧専用')));
  }

  async function savePage() {
    const id = pageId(), cal = calendar, draft = drafts.get(id);
    if (!draft || draft.saving || !writable() || draft.content.length > 5000) return;
    draft.saving = true;
    render(root);
    try {
      await save(cal, key, draft.content, draft.version);
      drafts.delete(id);
    } catch (error) {
      draft.error = error.message;
      if (error.status === 409 && getCalendar()?.id === cal) {
        try { await reload(); } catch (refreshError) { draft.error += ' ' + refreshError.message; }
      }
    } finally {
      draft.saving = false;
      if (root?.isConnected && getCalendar()?.id === cal) render(root);
    }
  }

  const fields = i => [...el('.wiki-editor').children[i]?.querySelectorAll('.wiki-text') || []];

  function edit(lines) {
    const data = source(), content = lines.join('\n');
    drafts.set(pageId(), {content, version:data.version});
    editorStamp = JSON.stringify([calendar, key, content, data.version, false, writable()]);
    status();
  }

  function focusLine(i, segment, pos) {
    const field = fields(i)[segment];
    field?.focus();
    field?.setSelectionRange(pos,pos);
  }

  function drawRows() {
    const editor = el('.wiki-editor');
    editor.replaceChildren();
    const data = source(), locked = !writable() || data.saving;
    data.content.split('\n').forEach((raw, i) => {
      const model = parseWikiLine(raw), row = document.createElement('div');
      row.className = 'wiki-row wiki-' + (model.kind === 'text' ? 'plain' : model.kind);
      editor.append(row);
      const saveLine = () => {
        const lines = source().content.split('\n');
        lines[i] = writeWikiLine(model);
        edit(lines);
      };
      function redraw(segment, pos) {
        saveLine();
        drawRows();
        focusLine(i,segment,pos);
      }
      function picker(trigger, change, restore, initial, remove) {
        root.querySelector('.wiki-picker')?.remove();
        const panel = document.createElement('div');
        panel.className = 'wiki-picker';
        row.append(panel);
        const close = () => { panel.remove(); restore(); };
        panel.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
        if (trigger === '@') showMembers(panel, change, initial);
        else showDate(panel, change, initial);
        const actions = document.createElement('div');
        actions.className = 'wiki-picker-actions';
        if (remove) actions.append(pickerButton(t('제거','Remove','削除'), remove));
        actions.append(pickerButton(t('닫기','Close','閉じる'), close));
        panel.append(actions);
      }
      function checkbox(checked, toggle) {
        const box = document.createElement('input');
        box.type = 'checkbox'; box.checked = checked; box.disabled = !!locked;
        box.setAttribute('aria-label',t('완료','Completed','完了'));
        box.onchange = () => { toggle(box.checked); saveLine(); };
        return box;
      }
      if (model.kind === 'task') {
        const box = checkbox(model.checked, checked => { model.checked = checked; });
        box.className = 'wiki-task-check';
        row.append(box);
      }
      model.parts.forEach((part, index) => {
        const segment = index / 2;
        if (typeof part !== 'string') {
          if ('checkbox' in part) {
            row.append(checkbox(part.checkbox, checked => { part.checkbox = checked; }));
            return;
          }
          const chip = pickerButton(part.date || '@'+part.member.name, () => {
            const change = value => {
              model.parts[index] = part.date ? {date:value} : {member:value};
              redraw(Math.ceil(segment),0);
            };
            const remove = () => {
              const before = model.parts[index-1], after = model.parts[index+1];
              model.parts.splice(index-1,3,before+after);
              redraw(Math.floor(segment),before.length);
            };
            picker(part.date ? '//' : '@', change, () => chip.focus(), part.date || part.member.id, remove);
          });
          chip.className = 'wiki-chip' + (part.date ? ' wiki-date-chip' : '');
          chip.disabled = !!locked;
          chip.title = part.date ? t('날짜 수정','Edit date','日付を編集') : t('담당자 수정','Edit assignee','担当者を編集');
          row.append(chip);
          return;
        }
        const wrap = document.createElement('span');
        wrap.className = 'wiki-segment';
        const field = document.createElement('textarea');
        field.rows = 1;
        field.className = 'wiki-text';
        field.readOnly = !!locked;
        field.value = part;
        field.setAttribute('aria-label',key+' · '+(i+1));
        wrap.append(field); row.append(wrap);
        const resize = () => { wrap.dataset.value = field.value; };
        resize();
        field.oninput = event => {
          const pos = field.selectionStart;
          model.parts[index] = field.value;
          if (event.isComposing) { saveLine(); resize(); return; }
          const pieces = field.value.split('\n');
          if (pieces.length > 1) {
            const before = field.value.slice(0,pos).split('\n');
            const lines = source().content.split('\n');
            const first = writeWikiLine({...model,parts:[...model.parts.slice(0,index),pieces[0]]});
            const last = writeWikiLine({parts:[pieces.at(-1),...model.parts.slice(index+1)]});
            lines.splice(i,1,first,...pieces.slice(1,-1),last);
            edit(lines); drawRows(); focusLine(i+before.length-1,before.length===1 ? segment : 0,before.at(-1).length);
            return;
          }
          if (index === 0 && model.kind === 'text' && /^(?:\[\]|- |h[1-3]\.|#{1,3} )$/.test(field.value)) {
            model.kind = parseWikiLine(field.value).kind;
            model.parts[0] = ''; redraw(0,0); return;
          }
          const before = field.value.slice(0,pos);
          if (before.endsWith('[]')) {
            model.parts.splice(index,1,before.slice(0,-2),{checkbox:false},field.value.slice(pos));
            redraw(segment+1,0); return;
          }
          saveLine(); resize();
          const trigger = /(?<!:)\/\/$/.test(before) ? '//' : /(?:^|\s)@$/.test(before) ? '@' : '';
          const oldPicker = row.querySelector('.wiki-picker');
          if (oldPicker) oldPicker.remove();
          if (trigger) picker(trigger, chosen => {
            model.parts.splice(index,1,field.value.slice(0,pos-trigger.length),
              trigger === '@' ? {member:chosen} : {date:chosen},field.value.slice(pos));
            redraw(segment+1,0);
          }, () => field.focus());
        };
        field.onkeydown = e => {
          if (locked || e.isComposing || e.keyCode === 229) return;
          const start = field.selectionStart, end = field.selectionEnd;
          const lines = source().content.split('\n');
          if (e.key === 'Enter') {
            e.preventDefault();
            if (model.parts.length === 1 && !field.value && model.kind !== 'text') {
              model.kind = 'text'; redraw(0,0); return;
            }
            const next = {kind:['bullet','task'].includes(model.kind) ? model.kind : 'text',
              parts:[field.value.slice(end),...model.parts.slice(index+1)]};
            model.parts.splice(index,model.parts.length-index,field.value.slice(0,start));
            lines.splice(i,1,writeWikiLine(model),writeWikiLine(next));
            edit(lines); drawRows(); focusLine(i+1,0,0);
          } else if (e.key === 'Backspace' && start === 0 && end === 0) {
            if (index) {
              e.preventDefault();
              const previous = model.parts[index-2];
              model.parts.splice(index-2,3,previous+field.value);
              redraw(segment-1,previous.length);
            } else if (model.kind !== 'text') {
              e.preventDefault(); model.kind = 'text'; redraw(0,0);
            } else if (i) {
              e.preventDefault();
              const previous = parseWikiLine(lines[i-1]), last = previous.parts.at(-1);
              const target = (previous.parts.length-1)/2;
              previous.parts.splice(-1,1,last+field.value,...model.parts.slice(1));
              lines.splice(i-1,2,writeWikiLine(previous));
              edit(lines); drawRows(); focusLine(i-1,target,last.length);
            }
          } else if (e.key === 'ArrowLeft' && !start && !end && index) {
            e.preventDefault(); focusLine(i,segment-1,fields(i)[segment-1].value.length);
          } else if (e.key === 'ArrowRight' && start === end && end === field.value.length && index+1 < model.parts.length) {
            e.preventDefault(); focusLine(i,segment+1,0);
          } else if (e.key === 'ArrowUp' && !start && i) {
            e.preventDefault(); const prev = fields(i-1); focusLine(i-1,prev.length-1,prev.at(-1).value.length);
          } else if (e.key === 'ArrowDown' && end === field.value.length && i+1 < lines.length) {
            e.preventDefault(); focusLine(i+1,0,0);
          }
        };
      });
    });
  }

  function pickerButton(label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.onclick = action;
    return button;
  }

  async function showMembers(picker, choose, initial) {
    const select = document.createElement('select');
    select.setAttribute('aria-label',t('담당자','Assignee','担当者'));
    select.add(new Option(t('담당자 선택','Select assignee','担当者を選択'),''));
    picker.append(select); select.focus();
    try {
      const people = await members(calendar);
      if (!picker.isConnected) return;
      for (const person of people) select.add(new Option(person.name,person.id));
      if (initial) select.value = initial;
      select.onchange = () => {
        const person = people.find(p=>p.id === select.value);
        if (person) choose(person);
      };
    } catch (error) { picker.append(document.createTextNode(error.message)); }
  }

  function showDate(picker, choose, initial) {
    const today = localDateKey(new Date());
    const input = document.createElement('input');
    input.type = 'text'; input.inputMode = 'numeric';
    input.placeholder = 'YYYY-MM-DD'; input.value = normalizeWikiDate(initial || '') || today;
    input.setAttribute('aria-label',t('날짜','Date','日付'));
    const grid = document.createElement('div');
    grid.className = 'wiki-date-calendar';
    const message = document.createElement('span');
    message.setAttribute('role','status');
    let month = new Date(input.value.slice(0,7)+'-01T12:00:00');
    const apply = () => {
      const key = normalizeWikiDate(input.value);
      if (key) choose(key);
      else { message.textContent = t('유효한 날짜를 입력하세요.','Enter a valid date.','有効な日付を入力してください。'); input.focus(); }
    };
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); apply(); }
    };
    input.oninput = () => {
      message.textContent = '';
      const key = normalizeWikiDate(input.value);
      if (key) {
        month = new Date(key.slice(0,7)+'-01T12:00:00');
        drawMonth();
      }
    };
    picker.append(input,pickerButton(t('적용','Apply','適用'),apply),message,grid);
    function drawMonth() {
      const heading = document.createElement('div');
      heading.className = 'wiki-date-month';
      const label = document.createElement('strong');
      label.textContent = month.toLocaleDateString(locale,{year:'numeric',month:'long'});
      const move = delta => {
        month.setMonth(month.getMonth()+delta); drawMonth();
        grid.querySelectorAll('.wiki-date-month button')[delta < 0 ? 0 : 1].focus();
      };
      const prev = pickerButton('‹',()=>move(-1)), next = pickerButton('›',()=>move(1));
      prev.setAttribute('aria-label',t('이전 달','Previous month','前の月'));
      next.setAttribute('aria-label',t('다음 달','Next month','次の月'));
      heading.append(prev,label,next);
      const days = document.createElement('div');
      days.className = 'wiki-date-days';
      for (let i=0;i<7;i++) {
        const weekday = document.createElement('span');
        weekday.textContent = new Date(2026,0,4+i).toLocaleDateString(locale,{weekday:'narrow'});
        days.append(weekday);
      }
      const selected = normalizeWikiDate(input.value);
      for (let day = 1; ; day++) {
        const date = new Date(month);
        date.setDate(day);
        if (date.getMonth() !== month.getMonth()) break;
        const key = localDateKey(date);
        const button = pickerButton(String(day),()=>choose(key));
        if (day === 1) button.style.gridColumnStart = String(month.getDay()+1);
        button.setAttribute('aria-label',key);
        button.setAttribute('aria-pressed',String(key === selected));
        if (key === today) button.setAttribute('aria-current','date');
        days.append(button);
      }
      grid.replaceChildren(heading,days);
    }
    drawMonth();
    input.focus(); input.select();
  }

  function renderTasks() {
    const body = el('.wiki-body'), user = getUser();
    body.innerHTML = `<div class="wiki-controls"><h3>To Do List</h3>${user ? `<label><input type="checkbox" class="wiki-mine"> ${t('내 할 일','Assigned to me', '自分のタスク')}</label>` : ''}</div><ul class="wiki-task-list"></ul>`;
    if (user) {
      el('.wiki-mine').checked = mine;
      el('.wiki-mine').onchange = e => { mine = e.target.checked; renderTasks(); };
    }
    const list = el('.wiki-task-list');
    const all = pages();
    for (const [id,draft] of drafts) if (id.startsWith(calendar+'/')) all.set(id.slice(calendar.length+1),draft);
    for (const [page,data] of [...all].sort(([a],[b])=>b.localeCompare(a))) {
      data.content.split('\n').forEach((line,i)=>{
        const task = parseWikiLine(line);
        if (task.kind !== 'task') return;
        const assignees = task.parts.flatMap(part => part.member ? [part.member] : []);
        if (user && mine && !assignees.some(member=>member.id === user)) return;
        const title = task.parts.filter(part=>typeof part === 'string').join(' ').trim();
        const details = [...assignees.map(member=>'@'+member.name), page,
          ...task.parts.flatMap(part=>part.date ? [part.date] : [])];
        const item = document.createElement('li');
        const btn = document.createElement('button');
        btn.innerHTML = `<span>${task.checked?'☑':'☐'} ${esc(title || t('할 일','To do', 'タスク'))}</span><small>${esc(details.join(' · '))}</small>`;
        btn.onclick = () => open(page,i); item.append(btn); list.append(item);
      });
    }
    if (!list.children.length) list.textContent = t('할 일이 없습니다.','No tasks.','タスクはありません。');
  }

  return {render, open};
}
