// "AI connections" in Settings > Account. Copy lives here (not in translations.js) because this file is served
// as is in every language.
export const aiConnectionCopy = {
 ko: {
  title: 'AI 연결', description: 'MCP를 지원하는 AI 앱에서 내 캘린더를 보거나 관리할 수 있어요. 연결한 AI 앱에는 내가 볼 수 있는 공유 캘린더의 일정과 메모도 전달돼요. Google에서 가져온 일정은 전달되지 않아요.',
  steps: 'AI 앱의 MCP 또는 커넥터 설정에 서버 주소를 넣고 연결을 시작하면 브라우저가 열려요. 로그인하고 권한을 고른 뒤 허용하면 연결돼요.', signInCommand: 'Claude Code에서 실행할 명령', signInAfter: '명령을 실행한 뒤 Claude Code에서 /mcp를 열어 moa-calendar 로그인을 선택하세요.',
  manual: '토큰으로 연결하기', manualText: '브라우저 로그인을 지원하지 않는 AI 앱에서는 토큰을 만들어 직접 등록하세요.', viaLogin: '브라우저에서 승인', viaToken: '토큰',
  name: '연결 이름', namePlaceholder: '예: Claude Code', access: '권한', read: '일정 보기만', write: '일정 보기, 추가, 수정, 삭제',
  create: '연결 만들기', none: '아직 연결한 AI가 없어요.',
  loading: '연결 목록을 불러오는 중…', loadError: '연결 목록을 불러오지 못했어요.', retry: '다시 시도',
  created: '연결을 만들었어요', once: '토큰은 지금 한 번만 볼 수 있어요. 비밀번호처럼 다른 사람에게 보여주지 마세요.',
  address: '서버 주소', token: '토큰', command: 'Claude Code에서 실행할 명령', copy: '복사', copied: '복사했어요.', copyFailed: '복사하지 못했어요. 직접 선택해 복사해 주세요.', done: '닫기',
  lastUsed: '최근 사용', neverUsed: '사용한 적 없음', expires: '만료', revoke: '해제',
  confirm: name => `${name} 연결을 해제할까요? 이 연결을 쓰는 AI는 더 이상 캘린더에 접근할 수 없어요.`, revoked: '연결을 해제했어요.',
 },
 en: {
  title: 'AI connections', description: 'Let an AI app that supports MCP view or manage your calendars. It also receives events and notes from shared calendars you can open. Events imported from Google are not shared.',
  steps: 'Add the server address in your AI app under MCP or connectors and start connecting. A browser opens: sign in, choose the access and allow it.', signInCommand: 'Command for Claude Code', signInAfter: 'After running it, open /mcp in Claude Code and sign in to moa-calendar.',
  manual: 'Connect with a token', manualText: 'If your AI app cannot sign in through the browser, create a token and register it yourself.', viaLogin: 'Approved in browser', viaToken: 'Token',
  name: 'Connection name', namePlaceholder: 'e.g. Claude Code', access: 'Access', read: 'View events only', write: 'View, add, change and delete events',
  create: 'Create connection', none: 'No AI is connected yet.',
  loading: 'Loading connections…', loadError: 'Could not load your connections.', retry: 'Retry',
  created: 'Connection created', once: 'You can see this token only once. Treat it like a password.',
  address: 'Server address', token: 'Token', command: 'Command for Claude Code', copy: 'Copy', copied: 'Copied.', copyFailed: 'Could not copy. Select the text and copy it yourself.', done: 'Close',
  lastUsed: 'Last used', neverUsed: 'Never used', expires: 'Expires', revoke: 'Disconnect',
  confirm: name => `Disconnect ${name}? The AI using it will lose access to your calendars.`, revoked: 'Disconnected.',
 },
 ja: {
  title: 'AI連携', description: 'MCP対応のAIアプリからカレンダーを表示・管理できます。閲覧できる共有カレンダーの予定とメモもAIアプリに渡されます。Googleから取り込んだ予定は渡されません。',
  steps: 'AIアプリのMCPまたはコネクター設定にサーバーアドレスを入力して連携を始めると、ブラウザーが開きます。ログインし、権限を選んで許可してください。', signInCommand: 'Claude Codeで実行するコマンド', signInAfter: '実行後、Claude Codeで/mcpを開き、moa-calendarにログインしてください。',
  manual: 'トークンで連携', manualText: 'ブラウザーでのログインに対応していないAIアプリでは、トークンを作成して登録してください。', viaLogin: 'ブラウザーで許可', viaToken: 'トークン',
  name: '連携名', namePlaceholder: '例: Claude Code', access: '権限', read: '予定の表示のみ', write: '予定の表示・追加・変更・削除',
  create: '連携を作成', none: '連携中のAIはまだありません。',
  loading: '連携を読み込み中…', loadError: '連携を読み込めませんでした。', retry: '再試行',
  created: '連携を作成しました', once: 'トークンが表示されるのは今回だけです。パスワードと同じように管理してください。',
  address: 'サーバーアドレス', token: 'トークン', command: 'Claude Codeで実行するコマンド', copy: 'コピー', copied: 'コピーしました。', copyFailed: 'コピーできませんでした。選択してコピーしてください。', done: '閉じる',
  lastUsed: '最終使用', neverUsed: '未使用', expires: '有効期限', revoke: '解除',
  confirm: name => `${name}の連携を解除しますか？このAIはカレンダーにアクセスできなくなります。`, revoked: '連携を解除しました。',
 },
};
const copyFor = locale => aiConnectionCopy[locale] || aiConnectionCopy.en;

export const claudeCodeCommand = (url, token) => `claude mcp add --transport http moa-calendar ${url}${token ? ` --header "Authorization: Bearer ${token}"` : ''}`;

const copyRow = (copy, esc, label, value) => `<div class="ai-secret"><span>${label}</span><div><code tabindex="0">${esc(value)}</code><button type="button" class="secondary" data-ai-copy="${esc(value)}" aria-label="${esc(`${label} ${copy.copy}`)}">${copy.copy}</button></div></div>`;

export function renderConnections(tokens, { locale, esc, formatDate }) {
 const copy = copyFor(locale);
 if (!tokens.length) return `<p class="muted small">${copy.none}</p>`;
 return `<ul class="login-device-list">${tokens.map(item => {
  const details = [
   item.can_write ? copy.write : copy.read,
   item.oauth ? copy.viaLogin : copy.viaToken,
   item.last_used_at ? `${copy.lastUsed} ${formatDate(item.last_used_at)}` : copy.neverUsed,
   `${copy.expires} ${formatDate(item.expires_at)}`,
  ].join(' · ');
  return `<li class="linked-account-item login-device"><div class="login-device-info"><strong>${esc(item.name)}</strong><small class="muted">${esc(details)}</small></div><button type="button" class="text-button danger" data-ai-revoke="${esc(item.id)}" data-ai-name="${esc(item.name)}" aria-label="${esc(`${item.name} ${copy.revoke}`)}">${copy.revoke}</button></li>`;
 }).join('')}</ul>`;
}

export function renderNewConnection({ url, token }, { locale, esc }) {
 const copy = copyFor(locale);
 const row = (label, value) => copyRow(copy, esc, label, value);
 return `<div class="ai-created" role="status"><strong>${copy.created}</strong><p class="muted small">${copy.once}</p>${row(copy.address, url)}${row(copy.token, token)}${row(copy.command, claudeCodeCommand(url, token))}<button type="button" class="text-button" data-ai-done>${copy.done}</button></div>`;
}

export function createAiConnections({ root, api, toast, locale, esc, confirm = message => window.confirm(message) }) {
 const copy = copyFor(locale);
 const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
 const formatDate = value => formatter.format(new Date(value));
 const url = `${location.origin}/mcp`;
 let request = 0;
 root.innerHTML = `<div class="section-title"><h3>${copy.title}</h3></div><p class="muted small">${copy.description}</p>
  <div class="ai-guide"><p class="muted small">${copy.steps}</p>${copyRow(copy, esc, copy.address, url)}${copyRow(copy, esc, copy.signInCommand, claudeCodeCommand(url))}<p class="muted small">${copy.signInAfter}</p></div>
  <div data-ai-list aria-live="polite"></div>
  <details class="ai-manual"><summary>${copy.manual}</summary><p class="muted small">${copy.manualText}</p><div data-ai-new></div>
  <form class="ai-connection-form"><label>${copy.name}<input name="name" maxlength="50" autocomplete="off" placeholder="${copy.namePlaceholder}" required></label>
  <label>${copy.access}<select name="access"><option value="read">${copy.read}</option><option value="write">${copy.write}</option></select></label>
  <button type="submit" class="secondary full">${copy.create}</button></form></details>`;
 const list = root.querySelector('[data-ai-list]'), created = root.querySelector('[data-ai-new]'), form = root.querySelector('form');
 async function load() {
  const id = ++request;
  if (!list.childElementCount) list.innerHTML = `<p class="muted small">${copy.loading}</p>`;
  try {
   const { tokens } = await api('/api/me/mcp-tokens');
   if (id === request) list.innerHTML = renderConnections(tokens, { locale, esc, formatDate });
  } catch {
   if (id === request) list.innerHTML = `<p class="muted small">${copy.loadError} <button type="button" class="text-button" data-ai-retry>${copy.retry}</button></p>`;
  }
 }
 form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('button');
  if (button.disabled) return;
  button.disabled = true;
  const id = request;
  try {
   const saved = await api('/api/me/mcp-tokens', 'POST', { name: form.elements.name.value, can_write: form.elements.access.value === 'write' });
   if (id !== request) return;
   created.innerHTML = renderNewConnection({ url, token: saved.token }, { locale, esc });
   form.reset();
   created.scrollIntoView({ block: 'nearest' });
   await load();
  } catch (error) { toast(error.message); }
  finally { button.disabled = false; }
 });
 root.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.hasAttribute('data-ai-retry')) return load();
  if (button.hasAttribute('data-ai-done')) return created.replaceChildren();
  if (button.dataset.aiCopy) {
   try { await navigator.clipboard.writeText(button.dataset.aiCopy); toast(copy.copied); } catch { toast(copy.copyFailed); }
   return;
  }
  if (!button.dataset.aiRevoke || !confirm(copy.confirm(button.dataset.aiName))) return;
  button.disabled = true;
  try {
   await api(`/api/me/mcp-tokens/${button.dataset.aiRevoke}`, 'DELETE', {});
   created.replaceChildren();
   toast(copy.revoked);
   await load();
  } catch (error) { toast(error.message); button.disabled = false; }
 });
 return { load, clear() { request++; created.replaceChildren(); list.replaceChildren(); form.reset(); } };
}
