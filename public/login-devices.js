// "Signed-in devices" in Settings > Account. Copy lives here (not in translations.js) because this file is served
// as is in every language.
export const loginDeviceCopy = {
 ko: {
  title: '로그인된 기기', description: '사용하지 않거나 모르는 기기는 로그아웃해 주세요. 해당 기기의 웹 푸시 알림도 함께 꺼져요.',
  current: '현재 기기', signOut: '로그아웃', signOutOthers: '다른 모든 기기에서 로그아웃',
  loading: '기기 목록을 불러오는 중…', loadError: '기기 목록을 불러오지 못했어요.', retry: '다시 시도',
  unknown: '확인되지 않은 기기', signedIn: '로그인', lastUsed: '최근 사용',
  confirmOne: name => `${name}에서 로그아웃할까요? 다시 사용하려면 로그인해야 해요.`,
  confirmOthers: '현재 기기를 제외한 모든 기기에서 로그아웃할까요?',
  doneOne: '선택한 기기에서 로그아웃했어요.', doneOthers: '다른 모든 기기에서 로그아웃했어요.',
  remoteEnded: '다른 기기에서 이 기기를 로그아웃했어요. 다시 로그인해 주세요.',
  names: {},
 },
 en: {
  title: 'Signed-in devices', description: 'Sign out devices you no longer use or do not recognize. Their web push notifications are turned off too.',
  current: 'This device', signOut: 'Sign out', signOutOthers: 'Sign out of all other devices',
  loading: 'Loading devices…', loadError: 'Could not load your devices.', retry: 'Retry',
  unknown: 'Unrecognized device', signedIn: 'Signed in', lastUsed: 'Last used',
  confirmOne: name => `Sign out of ${name}? You will need to sign in again to use it.`,
  confirmOthers: 'Sign out of every device except this one?',
  doneOne: 'The device was signed out.', doneOthers: 'All other devices were signed out.',
  remoteEnded: 'This device was signed out from another device. Please sign in again.',
  names: {'삼성 인터넷': 'Samsung Internet', '웹 브라우저': 'Web browser', '카카오톡': 'KakaoTalk', '인스타그램': 'Instagram', '네이버앱': 'NAVER', '라인': 'LINE'},
 },
 ja: {
  title: 'ログイン中のデバイス', description: '使っていないデバイスや心当たりのないデバイスはログアウトしてください。そのデバイスのWebプッシュ通知も停止します。',
  current: 'このデバイス', signOut: 'ログアウト', signOutOthers: '他のすべてのデバイスからログアウト',
  loading: 'デバイスを読み込み中…', loadError: 'デバイスを読み込めませんでした。', retry: '再試行',
  unknown: '不明なデバイス', signedIn: 'ログイン', lastUsed: '最終使用',
  confirmOne: name => `${name}からログアウトしますか？再度使用するにはログインが必要です。`,
  confirmOthers: 'このデバイス以外のすべてのデバイスからログアウトしますか？',
  doneOne: '選択したデバイスからログアウトしました。', doneOthers: '他のすべてのデバイスからログアウトしました。',
  remoteEnded: '別のデバイスからこのデバイスがログアウトされました。もう一度ログインしてください。',
  names: {'삼성 인터넷': 'Samsung Internet', '웹 브라우저': 'Webブラウザ', '카카오톡': 'カカオトーク', '인스타그램': 'Instagram', '네이버앱': 'NAVER', '라인': 'LINE'},
 },
};
const copyFor = locale => loginDeviceCopy[locale] || loginDeviceCopy.en;
export const remoteLogoutMessage = locale => copyFor(locale).remoteEnded;

export function deviceName(device, locale) {
 const copy = copyFor(locale);
 if (!device.os && (!device.browser || device.browser === '웹 브라우저')) return copy.unknown;
 return [device.os, copy.names[device.browser] || device.browser].filter(Boolean).join(' · ');
}

export function renderLoginDevices(devices, { locale, esc, formatTime }) {
 const copy = copyFor(locale);
 const items = devices.map(device => {
  const name = deviceName(device, locale);
  const times = [
   device.last_used_at && !device.is_current ? `${copy.lastUsed} ${formatTime(device.last_used_at)}` : '',
   `${copy.signedIn} ${formatTime(device.created_at)}`,
  ].filter(Boolean).join(' · ');
  const action = device.is_current
   ? `<span class="status-badge connected">${copy.current}</span>`
   : `<button type="button" class="text-button danger" data-login-device-end="${esc(device.id)}" data-login-device-name="${esc(name)}" aria-label="${esc(`${name} ${copy.signOut}`)}">${copy.signOut}</button>`;
  return `<li class="linked-account-item login-device"><div class="login-device-info"><strong>${esc(name)}</strong><small class="muted">${esc(times)}</small></div>${action}</li>`;
 }).join('');
 const others = devices.some(device => !device.is_current)
  ? `<button type="button" class="secondary full" data-login-device-end-others>${copy.signOutOthers}</button>` : '';
 return `<ul class="login-device-list">${items}</ul>${others}`;
}

export function createLoginDevices({ root, api, toast, locale, esc, confirm = message => window.confirm(message) }) {
 const copy = copyFor(locale);
 const formatter = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
 const formatTime = value => formatter.format(new Date(value));
 let request = 0;
 root.innerHTML = `<div class="section-title"><h3>${copy.title}</h3></div><p class="muted small">${copy.description}</p><div data-login-device-content aria-live="polite"></div>`;
 const content = root.querySelector('[data-login-device-content]');
 async function load() {
  const id = ++request;
  if (!content.querySelector('.login-device-list')) content.innerHTML = `<p class="muted small">${copy.loading}</p>`;
  try {
   const devices = await api('/api/me/sessions');
   if (id === request) content.innerHTML = renderLoginDevices(devices, { locale, esc, formatTime });
  } catch {
   if (id === request) content.innerHTML = `<p class="muted small">${copy.loadError} <button type="button" class="text-button" data-login-device-retry>${copy.retry}</button></p>`;
  }
 }
 root.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.hasAttribute('data-login-device-retry')) return load();
  const id = button.dataset.loginDeviceEnd;
  if (!id && !button.hasAttribute('data-login-device-end-others')) return;
  if (!confirm(id ? copy.confirmOne(button.dataset.loginDeviceName) : copy.confirmOthers)) return;
  button.disabled = true;
  try {
   await api(id ? `/api/me/sessions/${id}` : '/api/me/sessions', 'DELETE', {});
   toast(id ? copy.doneOne : copy.doneOthers);
   await load();
  } catch (error) {
   toast(error.message);
   button.disabled = false;
  }
 });
 return { load, clear() { request++; content.replaceChildren(); } };
}
