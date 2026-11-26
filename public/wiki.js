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

export function createWiki({locale, esc, getCalendar, getUser, pages, loading, defaultDate, members, save, reload, link, navigate}) {
  const t = (ko, en, ja) => locale === 'ja' ? ja : locale === 'en' ? en : ko;
  const drafts = new Map();
  let filter = {mode:'all', value:''};
  let root, calendar, key, view = 'page', mine = false, editorStamp, editorNode;
  const pageId = () => calendar + '/' + key;
  const stored = () => pages().get(key) || {title:'', period:defaultDate(), content:'', version:0};
  const source = () => drafts.get(pageId()) || stored();
  const writable = () => getCalendar()?.role !== 'viewer';
  const el = selector => root.querySelector(selector);

  function open(page = '', line, {period, filterPeriod, updateUrl = true} = {}) {
    key = page;
    if (filterPeriod) filter = {mode:filterPeriod.length === 7 ? 'month' : 'date',value:filterPeriod};
    if (period && !page) {
      drafts.set(pageId(), {...source(),period});
    }
    view = 'page';
    if (updateUrl) navigate(page);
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
      key = '';
      filter = {mode:'all', value:''};
      view = 'page';
    }
    if (!writable()) {
      for (const id of drafts.keys()) if (id.startsWith(calendar + '/')) drafts.delete(id);
    }
    if (!el('.wiki-body')) {
      root.innerHTML = `<header class="wiki-header"><h2>Wiki</h2><span class="task-board-cal-pill"></span></header>
        <nav class="wiki-tabs"><button data-tab="page">${t('게시판','Board','掲示板')}</button><button data-tab="todo">To Do List</button></nav>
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
    const body = el('.wiki-body');
    if (editorNode !== body) {
      body.innerHTML = '<section class="wiki-compose"></section><section class="wiki-posts"></section>';
      editorNode = body;
      editorStamp = null;
    }
    renderEditor();
    renderPosts();
  }

  const stamp = data => JSON.stringify([calendar,key,data.title,data.period,data.content,data.version,!!data.saving,writable()]);
  function renderEditor() {
    const data = source(), section = el('.wiki-compose');
    if (editorStamp === stamp(data)) return;
    editorStamp = stamp(data);
    if (key && !pages().has(key) && !drafts.has(pageId())) {
      section.innerHTML = `<p role="status">${loading() ? t('글을 불러오는 중…','Loading post…','投稿を読み込み中…') :
        t('글을 찾을 수 없습니다.','Post not found.','投稿が見つかりません。')}</p><button class="secondary wiki-new">${t('목록으로','Back to board','掲示板に戻る')}</button>`;
      el('.wiki-new').onclick = () => open();
      // Loading completion must replace even an unchanged empty draft.
      editorStamp = null;
      return;
    }
    if (!key && !writable()) { section.replaceChildren(); return; }
    const locked = !writable() || data.saving;
    const month = data.period.length === 7;
    section.innerHTML = `<div class="wiki-compose-heading"><h3>${key ? esc(data.title) : t('글 작성','Write a post','投稿を作成')}</h3>
      ${key ? `<a class="wiki-permalink" href="${esc(link(key))}">${t('글 주소','Post link','投稿リンク')}</a>` : ''}</div>
      ${key && writable() ? `<button class="secondary wiki-new">${t('새 글','New post','新規投稿')}</button>` : ''}
      ${!locked && !data.legacy ? `<label class="wiki-title-label">${t('제목','Title','タイトル')}
        <input class="wiki-title" maxlength="120" value="${esc(data.title)}"></label>` : ''}
      <div class="wiki-controls">
        <select class="wiki-scope" aria-label="${t('글 종류','Post type','投稿の種類')}" ${locked || data.legacy ? 'disabled' : ''}><option value="day">${t('일별','Daily','日別')}</option><option value="month">${t('월별','Monthly','月別')}</option></select>
        <input class="wiki-period" aria-label="${t('글 날짜','Post date','投稿日')}" ${locked || data.legacy ? 'disabled' : ''} type="${month ? 'month' : 'date'}" value="${esc(data.period)}">
      </div>
      ${!locked ? `<p class="wiki-hint">${t('[] 체크박스 · // 날짜 · @ 담당자 · - 목록 · h1. 제목','[] checkbox · // date · @ assignee · - bullet · h1. heading','[] チェックボックス · // 日付 · @ 担当者 · - リスト · h1. 見出し')}</p>` : ''}
      <div class="wiki-editor"></div><div class="wiki-footer"><span class="wiki-status" role="status"></span>
        <button class="secondary wiki-cancel">${t('취소','Cancel','キャンセル')}</button>
        <button class="primary wiki-save">${key ? t('저장','Save','保存') : t('등록','Publish','投稿')}</button></div>`;
    if (el('.wiki-new')) el('.wiki-new').onclick = () => open();
    if (el('.wiki-title')) el('.wiki-title').oninput = e => updateDraft({title:e.target.value});
    el('.wiki-scope').value = month ? 'month' : 'day';
    el('.wiki-scope').onchange = e => {
      const period = source().period;
      updateDraft({period:e.target.value === 'month' ? period.slice(0,7) : period+'-01'});
      editorStamp = null;
      renderEditor();
    };
    el('.wiki-period').onchange = e => { if (e.target.value && e.target.validity.valid) updateDraft({period:e.target.value}); };
    el('.wiki-cancel').onclick = () => { drafts.delete(pageId()); editorStamp = null; render(root); };
    el('.wiki-save').onclick = savePage;
    drawRows();
    status();
  }

  function renderPosts() {
    const section = el('.wiki-posts');
    if (!section.querySelector('.wiki-filter')) {
      section.innerHTML = `<h3>${t('글 목록','Posts','投稿一覧')}</h3>
        <div class="wiki-controls">
          <select class="wiki-filter" aria-label="${t('날짜 필터','Date filter','日付フィルター')}">
            <option value="all">${t('전체','All dates','すべて')}</option>
            <option value="month">${t('월별','By month','月別')}</option>
            <option value="date">${t('일별','By day','日別')}</option>
          </select><input class="wiki-filter-period" aria-label="${t('필터 날짜','Filter date','フィルターの日付')}" hidden>
        </div><ul class="wiki-post-list"></ul>`;
      el('.wiki-filter').onchange = e => {
        filter.mode = e.target.value;
        filter.value = filter.mode === 'month' ? defaultDate().slice(0,7) : defaultDate();
        renderPosts();
      };
      el('.wiki-filter-period').onchange = e => {
        filter.value = e.target.value;
        renderPosts();
      };
    }
    el('.wiki-filter').value = filter.mode;
    const period = el('.wiki-filter-period');
    period.hidden = filter.mode === 'all';
    if (filter.mode !== 'all') {
      period.type = filter.mode;
      period.value = filter.value;
    }
    const posts = [...pages().values()].filter(post => !filter.value || filter.mode === 'all' ||
      (filter.mode === 'month' ? post.period.slice(0,7) : post.period) === filter.value)
      .sort((a,b)=>b.period.localeCompare(a.period) || String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
    const list = el('.wiki-post-list');
    list.replaceChildren();
    for (const post of posts) {
      const item = document.createElement('li');
      const anchor = document.createElement('a');
      anchor.href = link(post.id);
      if (post.id === key) anchor.setAttribute('aria-current','page');
      anchor.innerHTML = `<strong>${esc(post.title)}</strong><time>${esc(post.period)}</time>`;
      anchor.onclick = e => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault(); open(post.id); el('.wiki-compose')?.scrollIntoView({block:'nearest'});
      };
      item.append(anchor); list.append(item);
    }
    if (!posts.length) {
      const message = document.createElement('li');
      message.className = 'muted';
      message.textContent = loading() ? t('글을 불러오는 중…','Loading posts…','投稿を読み込み中…') : t('이 기간에 글이 없습니다.','No posts for this period.','この期間に投稿はありません。');
      list.append(message);
    }
  }

  function status() {
    const draft = drafts.get(pageId());
    el('.wiki-save').hidden = !writable() || (key && !draft);
    el('.wiki-cancel').hidden = !draft || !writable();
    el('.wiki-save').disabled = !draft || !!draft.saving || draft.content.length > 5000 || (!draft.legacy && !draft.title.trim());
    el('.wiki-cancel').disabled = !!draft?.saving;
    el('.wiki-status').textContent = draft?.error || (draft ? (draft.saving ? t('저장 중…','Saving…','保存中…') :
      t('저장 전','Unsaved','未保存') + ' · ' + draft.content.length + ' / 5,000') : (writable() ? '' : t('보기 전용','Read only','閲覧専用')));
  }

  async function savePage() {
    const id = pageId(), cal = calendar, post = key, draft = drafts.get(id);
    if (!draft || draft.saving || !writable() || draft.content.length > 5000 || (!draft.legacy && !draft.title.trim())) return;
    draft.saving = true;
    render(root);
    try {
      const saved = await save(cal,post,draft);
      drafts.delete(id);
      if (saved && getCalendar()?.id === cal && pageId() === id && view === 'page' && !root.hidden) open(saved.id);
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

  function updateDraft(patch) {
    const data = {...source(),...patch,error:''};
    drafts.set(pageId(),data);
    editorStamp = stamp(data);
    status();
  }

  function edit(lines) {
    updateDraft({content:lines.join('\n')});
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
    for (const [id,draft] of drafts) if (id.startsWith(calendar+'/') && id !== calendar+'/') all.set(id.slice(calendar.length+1),draft);
    for (const [page,data] of [...all].sort(([a],[b])=>b.localeCompare(a))) {
      data.content.split('\n').forEach((line,i)=>{
        const task = parseWikiLine(line);
        if (task.kind !== 'task') return;
        const assignees = task.parts.flatMap(part => part.member ? [part.member] : []);
        if (user && mine && !assignees.some(member=>member.id === user)) return;
        const title = task.parts.filter(part=>typeof part === 'string').join(' ').trim();
        const details = [...assignees.map(member=>'@'+member.name), data.title, data.period,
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
