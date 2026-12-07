import { chromium } from '/Users/sean/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
const OUT = process.argv[2];
rmSync(`${OUT}/frames`, {recursive: true, force: true}); mkdirSync(`${OUT}/frames`);

const pad = n => String(n).padStart(2, '0');
const day = off => { const d = new Date(); d.setDate(d.getDate() + off); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const cards = [
  {id: 'c1', task_no: 1, status: 'todo', title: '장보기 체크리스트', description: '', color: 'blue', assignee_id: 'sb-u2', assignee_name: '민수', due_date: day(1), sort_order: 0},
  {id: 'c2', task_no: 2, status: 'todo', title: '주말 여행 숙소 예약', description: '', color: 'peach', assignee_id: 'sb-u1', assignee_name: '지영', due_date: day(4), sort_order: 10},
  {id: 'c3', task_no: 3, status: 'todo', title: '생일 케이크 주문', description: '', color: 'yellow', assignee_id: null, assignee_name: '', due_date: day(2), sort_order: 20},
  {id: 'c4', task_no: 4, status: 'in_progress', title: '사진 앨범 정리', description: '', color: 'lavender', assignee_id: 'sb-u1', assignee_name: '지영', due_date: day(6), sort_order: 0},
  {id: 'c5', task_no: 5, status: 'done', title: '모임 장소 정하기', description: '', color: 'sage', assignee_id: 'sb-u2', assignee_name: '민수', due_date: '', sort_order: 0, completed_at: new Date(Date.now() - 4 * 864e5).toISOString()},
  {id: 'c6', task_no: 6, status: 'done', title: '회비 정산', description: '', color: 'blue', assignee_id: 'sb-u1', assignee_name: '지영', due_date: '', sort_order: 10, completed_at: new Date(Date.now() - 20 * 864e5).toISOString()},
];

const browser = await chromium.launch({args: ['--lang=ko-KR']});
const ctx = await browser.newContext({viewport: {width: 360, height: 640}, deviceScaleFactor: 3, isMobile: true, hasTouch: true, locale: 'ko-KR'});
await ctx.addInitScript(([cards]) => {
  localStorage.setItem('moa_language', 'ko');
  localStorage.setItem('moa_quick_add_used', '1');
  if (!sessionStorage.getItem('seeded')) { localStorage.setItem('moa_sandbox_task_cards_v1', JSON.stringify(cards)); sessionStorage.setItem('seeded', '1'); }
  addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = `#sandbox-banner,.app-footer,.site-footer,footer.fixed-footer,[class*=donate]{display:none!important}
      .tap-ripple{position:fixed;z-index:99999;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:rgba(56,102,78,.35);border:2px solid rgba(56,102,78,.7);pointer-events:none;animation:tap .55s ease-out forwards}
      @keyframes tap{from{transform:scale(.4);opacity:1}to{transform:scale(1.5);opacity:0}}`;
    document.head.append(st);
    document.addEventListener('pointerdown', e => { const r = document.createElement('div'); r.className = 'tap-ripple'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px'; document.body.append(r); setTimeout(() => r.remove(), 700); }, true);
  });
}, [cards]);
const page = await ctx.newPage();
await page.goto('http://localhost:3917/?try=1');
await page.waitForSelector('#workspace-root');
await page.waitForTimeout(1500);

// Hide whatever fixed footer holds the donate link.
await page.evaluate(() => { for (const el of document.querySelectorAll('a,button')) if (/후원하기/.test(el.textContent)) { let n = el; while (n.parentElement && n.parentElement !== document.body) n = n.parentElement; n.style.display = 'none'; } });

const frames = [];
const cdp = await ctx.newCDPSession(page);
cdp.on('Page.screencastFrame', async ({data, metadata, sessionId}) => {
  const i = frames.length; frames.push(metadata.timestamp);
  writeFileSync(`${OUT}/frames/f${String(i).padStart(5, '0')}.jpg`, Buffer.from(data, 'base64'));
  cdp.send('Page.screencastFrameAck', {sessionId}).catch(() => {});
});
await cdp.send('Page.startScreencast', {format: 'jpeg', quality: 92, maxWidth: 1080, maxHeight: 1920, everyNthFrame: 1});
// Keep frames flowing even when nothing moves: a 1px invisible ticker.
await page.evaluate(() => { const t = document.createElement('div'); t.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:.01;z-index:99999'; document.body.append(t); let k = 0; setInterval(() => { t.style.background = (k++ % 2) ? '#fff' : '#fefefe'; }, 33); });

const marks = [];
const mark = name => marks.push({name, t: Date.now() / 1000});
const wait = ms => page.waitForTimeout(ms);
const tap = async sel => { const l = page.locator(sel).first(); await l.scrollIntoViewIfNeeded(); await wait(150); await l.click(); };

await wait(400);
mark('calendar');            await wait(3200);
mark('quickadd');            await tap('#quick-add-input');
await page.locator('#quick-add-input').pressSequentially('금요일 저녁 7시 @홍대 생일파티', {delay: 85});
await wait(700);             await tap('#quick-add-submit');
await wait(2200);
mark('switch');              await tap('.mobile-bottom-nav [data-workspace-mode=todo]');
await wait(2000);
mark('add');                 await tap('#todo-add-title');
await page.locator('#todo-add-title').pressSequentially('발표 자료 준비', {delay: 110});
await wait(400);             await page.selectOption('#todo-add-assignee', 'sb-u1');
await wait(500);             await page.fill('#todo-add-due', day(3));
await wait(600);             await tap('#todo-add-form button[type=submit]');
await wait(2000);
mark('sort');                await tap('[data-todo-sort=person]');
await wait(2200);
mark('done');                await tap('.todo-row .todo-check');
await wait(1000);            await tap('[data-todo-tab=done]');
await wait(2600);
mark('board');               await tap('.mobile-bottom-nav [data-workspace-mode=board]');
await wait(2800);
mark('end');

await cdp.send('Page.stopScreencast');
await wait(300);
writeFileSync(`${OUT}/timeline.json`, JSON.stringify({frames, marks}));
console.log('frames', frames.length, 'span', (frames.at(-1) - frames[0]).toFixed(1), 's');
console.log(marks.map(m => `${m.name}@${(m.t - frames[0]).toFixed(2)}`).join(' '));
await browser.close();
