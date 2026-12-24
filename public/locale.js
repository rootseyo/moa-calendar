import { translateError } from './translations.js?v=20261224-calendar-layers-v1';

// Theme: only 'light' (default) and 'dark' are supported. Initial paint is handled by /theme.js.
export const THEMES=['light','dark'];
const THEME_COLORS={light:'#38664e',dark:'#1a2420'};
const normalizeTheme=value=>value==='dark'?'dark':'light';
export function applyTheme(value){
 const theme=normalizeTheme(value);
 const root=document.documentElement;
 root.setAttribute('data-theme',theme);
 root.style.colorScheme=theme;
 document.querySelector('meta[name="color-scheme"]')?.setAttribute('content',theme);
 document.querySelector('meta[name="theme-color"]')?.setAttribute('content',THEME_COLORS[theme]);
 return theme;
}
export function getTheme(){
 try{return normalizeTheme(localStorage.getItem('color-scheme'));}catch{return 'light';}
}
export function setTheme(value){
 const theme=normalizeTheme(value);
 try{
  if(theme==='dark')localStorage.setItem('color-scheme','dark');
  else localStorage.removeItem('color-scheme');
 }catch{}
 return applyTheme(theme);
}
applyTheme(getTheme());
window.addEventListener('storage',e=>{
 if(e.key==='color-scheme')applyTheme(e.newValue);
});

const supportedLanguages = ['en','ko','ja'];
const publicLocale = location.pathname.match(/^\/(en|ko|ja)\/?$/)?.[1];
let savedLanguage;
function rememberLanguage(language) {
 try { localStorage.setItem('moa_language',language); } catch {}
 document.cookie = `moa_language=${language}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
try { savedLanguage=localStorage.getItem('moa_language'); } catch {}
const serverLanguage = document.documentElement.lang;
export const locale=publicLocale || (supportedLanguages.includes(savedLanguage) ? savedLanguage :
 supportedLanguages.includes(serverLanguage) ? serverLanguage : 'en');
export const translateMessage=message=>translateError(message,locale);
if(publicLocale || savedLanguage===locale)rememberLanguage(locale);
// Upgrade a language choice saved before server-rendered locale cookies were introduced.
const refreshLanguage = serverLanguage !== locale && navigator.onLine &&
 document.cookie.split('; ').includes('moa_language='+locale);
if(refreshLanguage)location.reload();

let savedRegion;
try{savedRegion=localStorage.getItem('moa_region');}catch{}
export function detectRegion(){
 try{
  const tz=(Intl.DateTimeFormat().resolvedOptions().timeZone||'').toLowerCase();
  if(tz.includes('seoul')||tz.includes('korea'))return 'KR';
  if(tz.includes('tokyo')||tz.includes('japan'))return 'JP';
  if(tz.includes('london')||tz.includes('britain'))return 'GB';
  if(tz.startsWith('america/')||tz.startsWith('us/'))return 'US';
 }catch{}
 const navLang=(navigator.languages?.[0]||navigator.language||'').toLowerCase();
 if(navLang.includes('ko')||navLang.includes('kr'))return 'KR';
 if(navLang.includes('ja')||navLang.includes('jp'))return 'JP';
 if(navLang.includes('gb')||navLang.includes('uk'))return 'GB';
 if(navLang.includes('en')||navLang.includes('us'))return 'US';
 return 'KR';
}
export const region=savedRegion&&['KR','US','JP','GB','none'].includes(savedRegion)?savedRegion:(savedRegion==='none'?'none':detectRegion());

export function languageControl(){
 const label={en:'Language',ko:'언어',ja:'言語'}[locale];
 return `<label class="language-control"><span>${label}</span><select data-language aria-label="${label}">${Object.entries({en:'English',ko:'한국어',ja:'日本語'}).map(([code,name])=>`<option value="${code}" ${locale===code?'selected':''}>${name}</option>`).join('')}</select></label>`;
}

export function regionControl(){
 const choice=savedRegion||'auto';
 const label=translateMessage('지역 (공휴일)');
 return `<label class="language-control region-control"><span>${label}</span><select data-region aria-label="${label}">${Object.entries({auto:'자동 (브라우저 기준)',KR:'대한민국',US:'미국',JP:'일본',GB:'영국',none:'공휴일 표시 안 함'}).map(([code,name])=>`<option value="${code}" ${choice===code?'selected':''}>${translateMessage(name)}</option>`).join('')}</select></label>`;
}

export function localeSettingsControl(){
 return `${languageControl()}${regionControl()}`;
}

document.documentElement.lang=locale;
const settings=document.querySelector('#language-settings');
if(settings)settings.innerHTML=localeSettingsControl();
document.addEventListener('change',event=>{
 if(event.target.matches('[data-language]')){
  const next=event.target.value;
  if(!supportedLanguages.includes(next))return;
  rememberLanguage(next);
  if(location.pathname==='/'||publicLocale)location.href='/'+next+'/'+location.search+location.hash;
  else location.reload();
  return;
 }
 if(event.target.matches('[data-region]')){
  const next=event.target.value;
  try{if(next==='auto')localStorage.removeItem('moa_region');else localStorage.setItem('moa_region',next);}catch{}
  location.reload();
  return;
 }
});
// Do not await: app.js imports this module for locale helpers.
if(!refreshLanguage)import(locale==='ja'?'/app.ja.js?v=20261224-calendar-layers-v1':locale==='en'?'/app.en.js?v=20261224-calendar-layers-v1':'/app.js?v=20261224-calendar-layers-v1').catch(error=>{
 const app=document.querySelector('#app');
 app.replaceChildren();
 const wrap=document.createElement('main');wrap.className='loading';
 const box=document.createElement('div');box.className='loading-box';
 const heading=document.createElement('h1');heading.className='loading-title';
 heading.textContent=locale==='ja'?'ページを再読み込みしてください':locale==='en'?'Please reload the page':'페이지를 새로고침해 주세요';
 const sub=document.createElement('p');sub.className='loading-sub';
 sub.textContent=locale==='ja'?'新しいバージョンが公開されました。':locale==='en'?'A new version has been deployed.':'새로운 업데이트가 배포되었습니다.';
 const btn=document.createElement('button');btn.type='button';btn.className='primary';
 btn.textContent=locale==='ja'?'再読み込み':locale==='en'?'Reload':'새로고침';
 btn.onclick=()=>{
  try{
   if('serviceWorker' in navigator)navigator.serviceWorker.getRegistrations().then(rs=>rs.forEach(r=>r.unregister()));
   if('caches' in window)caches.keys().then(ks=>ks.forEach(k=>caches.delete(k)));
  }catch{}
  location.href=location.pathname+(location.search?location.search+'&':'?')+'_t='+Date.now();
 };
 box.append(heading,sub,btn);wrap.append(box);app.append(wrap);
 console.error(error);
});
