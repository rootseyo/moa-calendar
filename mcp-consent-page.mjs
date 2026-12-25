// Server-rendered page an AI app opens in the browser: sign in, then choose what to allow.
const VERSION = '20261225-oauth-v1';
const COPY = {
 ko: {
  brand: '모아 캘린더', title: 'AI 앱 연결',
  loginTitle: '로그인하고 AI 앱 연결하기', loginText: 'AI 앱이 모아 캘린더 연결을 요청했어요. 먼저 내 계정으로 로그인해 주세요.',
  google: 'Google로 계속하기', kakao: '카카오로 계속하기', or: '또는 이메일로 로그인', email: '이메일', password: '비밀번호', login: '로그인', signup: '계정이 없나요? 모아에서 가입한 뒤 AI 앱에서 다시 연결해 주세요.',
  consentTitle: name => `${name}에 내 캘린더를 연결할까요?`, signedIn: '로그인 계정', switch: '다른 계정 사용',
  returns: '허용하면 돌아갈 곳', thisComputer: '이 컴퓨터에서 실행 중인 앱', publisher: '앱 제공자 주소',
  localWarning: '앱 이름은 앱이 스스로 알려준 정보예요. 방금 이 컴퓨터에서 직접 연결을 시작했을 때만 허용해 주세요.',
  unverified: '앱 이름은 앱이 스스로 알려준 정보예요. 돌아갈 곳의 주소가 내가 쓰는 AI 앱의 주소인지 확인해 주세요.',
  access: '허용할 권한', read: '일정 보기만', readText: '캘린더 목록과 일정을 볼 수 있어요.', write: '일정 보기, 추가, 수정, 삭제', writeText: '공유 캘린더를 바꾸면 다른 멤버에게도 보여요.',
  data: '이 앱에는 내가 볼 수 있는 공유 캘린더의 일정과 메모도 전달돼요. Google에서 가져온 일정은 전달되지 않아요.', privacy: '개인정보 처리방침',
  revoke: '연결은 365일 동안 유효하고, 설정 > 계정 및 프로필 > AI 연결에서 언제든 해제할 수 있어요.', allow: '허용', deny: '취소', done: 'AI 앱으로 돌아가는 중이에요. 이 창은 닫아도 돼요.',
  errorTitle: '연결할 수 없어요', errors: { client: 'AI 앱의 정보를 확인하지 못했어요. AI 앱에서 연결을 다시 시작해 주세요.', request: '연결 요청이 올바르지 않아요. AI 앱에서 연결을 다시 시작해 주세요.', busy: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.', limit: 'AI 연결을 더 만들 수 없어요. 설정에서 쓰지 않는 연결을 해제한 뒤 다시 시도해 주세요.', account: '로그인한 계정이 바뀌었어요. 페이지를 새로고침해 주세요.', login: '로그인이 만료됐어요. 페이지를 새로고침해 주세요.', credentials: '이메일 또는 비밀번호를 확인해 주세요.', attempts: '로그인 시도가 많아요. 15분 후 다시 시도해 주세요.', other: '잠시 후 다시 시도해 주세요.' }, home: '모아 캘린더로 이동',
 },
 en: {
  brand: 'Moa Calendar', title: 'Connect an AI app',
  loginTitle: 'Sign in to connect your AI app', loginText: 'An AI app wants to connect to Moa Calendar. Sign in to your account first.',
  google: 'Continue with Google', kakao: 'Continue with Kakao', or: 'or sign in with email', email: 'Email', password: 'Password', login: 'Sign in', signup: 'No account yet? Sign up on Moa, then connect again from the AI app.',
  consentTitle: name => `Connect your calendars to ${name}?`, signedIn: 'Signed in as', switch: 'Use another account',
  returns: 'You will return to', thisComputer: 'An app running on this computer', publisher: 'App publisher address',
  localWarning: 'The app chose this name itself. Allow it only if you just started connecting from this computer.',
  unverified: 'The app chose this name itself. Check that the address you will return to belongs to the AI app you use.',
  access: 'Access to allow', read: 'View events only', readText: 'See your calendars and events.', write: 'View, add, change and delete events', writeText: 'Other members see changes to shared calendars.',
  data: 'This app also receives events and notes from shared calendars you can open. Events imported from Google are not shared.', privacy: 'Privacy policy',
  revoke: 'The connection lasts 365 days. You can end it any time in Settings > Account > AI connections.', allow: 'Allow', deny: 'Cancel', done: 'Returning to the AI app. You can close this window.',
  errorTitle: 'Could not connect', errors: { client: 'We could not verify the AI app. Start connecting again from the app.', request: 'The connection request is not valid. Start connecting again from the AI app.', busy: 'Too many requests. Try again in a minute.', limit: 'You have reached the limit of AI connections. Disconnect one you do not use in Settings, then try again.', account: 'You are now signed in to a different account. Reload this page.', login: 'Your sign-in has expired. Reload this page.', credentials: 'Check your email and password.', attempts: 'Too many sign-in attempts. Try again in 15 minutes.', other: 'Please try again in a moment.' }, home: 'Go to Moa Calendar',
 },
 ja: {
  brand: 'モアカレンダー', title: 'AIアプリの連携',
  loginTitle: 'ログインしてAIアプリを連携', loginText: 'AIアプリがモアカレンダーとの連携をリクエストしました。まずログインしてください。',
  google: 'Googleで続ける', kakao: 'Kakaoで続ける', or: 'またはメールでログイン', email: 'メールアドレス', password: 'パスワード', login: 'ログイン', signup: 'アカウントをお持ちでない場合は、モアで登録してからAIアプリでもう一度連携してください。',
  consentTitle: name => `${name}にカレンダーを連携しますか？`, signedIn: 'ログイン中のアカウント', switch: '別のアカウントを使う',
  returns: '許可後の移動先', thisComputer: 'このコンピューターで実行中のアプリ', publisher: 'アプリ提供元のアドレス',
  localWarning: 'アプリ名はアプリ自身が申告したものです。このコンピューターで連携を始めた場合のみ許可してください。',
  unverified: 'アプリ名はアプリ自身が申告したものです。移動先がお使いのAIアプリのアドレスか確認してください。',
  access: '許可する権限', read: '予定の表示のみ', readText: 'カレンダー一覧と予定を表示できます。', write: '予定の表示・追加・変更・削除', writeText: '共有カレンダーの変更は他のメンバーにも表示されます。',
  data: '閲覧できる共有カレンダーの予定とメモもこのアプリに渡されます。Googleから取り込んだ予定は渡されません。', privacy: 'プライバシーポリシー',
  revoke: '連携は365日間有効で、設定のアカウント画面にある「AI連携」からいつでも解除できます。', allow: '許可', deny: 'キャンセル', done: 'AIアプリに戻ります。このウィンドウは閉じてもかまいません。',
  errorTitle: '連携できませんでした', errors: { client: 'AIアプリの情報を確認できませんでした。アプリからもう一度連携してください。', request: '連携リクエストが正しくありません。AIアプリからもう一度連携してください。', busy: 'リクエストが多すぎます。しばらくしてからお試しください。', limit: 'AI連携の上限に達しました。設定で使わない連携を解除してからお試しください。', account: 'ログイン中のアカウントが変わりました。ページを再読み込みしてください。', login: 'ログインの有効期限が切れました。ページを再読み込みしてください。', credentials: 'メールアドレスとパスワードを確認してください。', attempts: 'ログインの試行回数が多すぎます。15分後にお試しください。', other: 'しばらくしてからもう一度お試しください。' }, home: 'モアカレンダーへ',
 },
};
export const consentCopy = COPY;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const STYLE = `:root{color-scheme:light dark;--bg:#f8faf7;--surface:#fff;--subtle:#f5f7f1;--text:#283b33;--muted:#5f6b62;--border:#d9e0d6;--green:#38664e;--on:#fff;--warn:#fff7e6;--warn-text:#6b4a0b;--bad:#b3392b}
@media(prefers-color-scheme:dark){:root{--bg:#141b18;--surface:#1c2521;--subtle:#18201d;--text:#e6efe9;--muted:#9aaea2;--border:#34453d;--green:#63b384;--on:#0f1a14;--warn:#383118;--warn-text:#fce99f;--bad:#fca5a5}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--bg);color:var(--text);font:15px/1.6 Inter,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;word-break:keep-all;overflow-wrap:anywhere}
main{width:100%;max-width:440px;padding:28px;background:var(--surface);border:1px solid var(--border);border-radius:16px}
.brand{display:flex;align-items:center;gap:8px;margin:0 0 20px;font-weight:700;color:var(--green)}.brand img{width:28px;height:28px}
h1{margin:0 0 8px;font-size:22px;line-height:1.35}p{margin:0 0 16px}.muted{color:var(--muted);font-size:13px}
dl{display:grid;gap:10px;margin:16px 0;padding:14px;background:var(--subtle);border-radius:10px}dl div{display:grid;gap:1px}dt{color:var(--muted);font-size:12px}dd{margin:0;font-weight:600}
fieldset{display:grid;gap:8px;margin:0 0 16px;padding:0;border:0}legend{margin-bottom:8px;font-weight:600}
.choice{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;align-items:center;padding:12px 14px;border:1px solid var(--border);border-radius:10px;cursor:pointer}.choice:has(:checked){border-color:var(--green);box-shadow:inset 0 0 0 1px var(--green)}.choice input{width:18px;height:18px;margin:0;accent-color:var(--green)}.choice small{grid-column:2;color:var(--muted);font-size:13px}
.note{padding:12px 14px;border-radius:10px;background:var(--warn);color:var(--warn-text);font-size:13px}
form{display:grid;gap:12px;margin:0}form label.field{display:grid;gap:5px;font-size:13px;font-weight:600}
.field input{width:100%;min-height:46px;padding:0 12px;border:1px solid var(--border);border-radius:10px;background:var(--surface);color:var(--text);font:inherit;font-size:16px}
button,.button{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;padding:0 16px;border:1px solid var(--border);border-radius:10px;background:var(--surface);color:var(--text);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
button:disabled{opacity:.6;cursor:default}.primary{border-color:var(--green);background:var(--green);color:var(--on)}.kakao{border-color:#fee500;background:#fee500;color:#191600}
.actions,.social{display:grid;gap:8px;margin:0 0 16px}.link{display:inline;width:auto;min-height:0;padding:0;border:0;background:none;color:var(--green);font-size:13px;text-decoration:underline}
a{color:var(--green)}:focus-visible{outline:2px solid var(--green);outline-offset:2px}.error{margin:0;color:var(--bad);font-size:14px}.or{margin:0 0 12px;text-align:center}
@media(max-width:480px){main{padding:22px 18px}}`;

const VIEWS = {
 login: (c, { providers, next }) => `<h1>${c.loginTitle}</h1><p>${c.loginText}</p>
${providers.google || providers.kakao ? `<div class="social">${providers.kakao ? `<a class="button kakao" href="/auth/kakao?next=${esc(encodeURIComponent(next))}">${c.kakao}</a>` : ''}${providers.google ? `<a class="button" href="/auth/google?next=${esc(encodeURIComponent(next))}">${c.google}</a>` : ''}</div><p class="muted or">${c.or}</p>` : ''}
<form id="login" method="post"><label class="field">${c.email}<input type="email" name="email" autocomplete="username" required></label><label class="field">${c.password}<input type="password" name="password" autocomplete="current-password" maxlength="128" required></label><p class="error" role="alert" hidden></p><button class="primary">${c.login}</button></form>
<p class="muted" style="margin:16px 0 0">${c.signup} <a href="/">${c.home}</a></p>`,
 consent: (c, { userName, account, client, mayWrite, returnHost, local }) => `<h1>${esc(c.consentTitle(client.name))}</h1>
<p class="muted">${c.signedIn} <strong>${esc(userName)}</strong> · <button type="button" class="link" id="switch">${c.switch}</button></p>
<dl>${client.verifiedHost ? `<div><dt>${c.publisher}</dt><dd>${esc(client.verifiedHost)}</dd></div>` : ''}<div><dt>${c.returns}</dt><dd>${local ? `${c.thisComputer} (${esc(returnHost)})` : esc(returnHost)}</dd></div></dl>
${local || !client.verifiedHost ? `<p class="note">${local ? c.localWarning : c.unverified}</p>` : ''}
<form id="consent" method="post" data-account="${esc(account)}"><fieldset><legend>${c.access}</legend>
<label class="choice"><input type="radio" name="access" value="read" checked><strong>${c.read}</strong><small>${c.readText}</small></label>
${mayWrite ? `<label class="choice"><input type="radio" name="access" value="write"><strong>${c.write}</strong><small>${c.writeText}</small></label>` : ''}</fieldset>
<p class="muted" style="margin:0">${c.data} <a href="/privacy" target="_blank" rel="noopener">${c.privacy}</a></p><p class="error" role="alert" hidden></p>
<div class="actions" style="margin:0"><button class="primary" value="allow">${c.allow}</button><button type="submit" value="deny">${c.deny}</button></div></form>
<p id="done" role="status" hidden>${c.done}</p><p class="muted" style="margin:16px 0 0">${c.revoke}</p>`,
 error: (c, { reason }) => `<h1>${c.errorTitle}</h1><p>${c.errors[reason] || c.errors.other}</p><a class="button" href="/">${c.home}</a>`,
};

export function renderConsentPage({ language, view, ...data }) {
 const c = COPY[language] || COPY.en;
 return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${c.title} · ${c.brand}</title><link rel="icon" href="/favicon.svg"><style>${STYLE}</style></head><body data-errors="${esc(JSON.stringify(c.errors))}"><main><p class="brand"><img src="/favicon.svg" alt="">${c.brand}</p>${VIEWS[view](c, data)}</main>${view === 'error' ? '' : `<script type="module" src="/oauth-consent.js?v=${VERSION}"></script>`}</body></html>`;
}
