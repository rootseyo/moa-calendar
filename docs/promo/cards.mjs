import { chromium } from '/Users/sean/.npm/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs';
const OUT = process.argv[2];
const FONT = `font-family:'Apple SD Gothic Neo',sans-serif;letter-spacing:-0.02em;`;
const GREEN = '#38664e', INK = '#1f2e26', BG = '#eef2ea';
// Phone screen sits at x=108 y=270, 864x1536 (the 1080x1920 capture scaled by 0.8).
const frame = `<body style="margin:0;width:1080px;height:1920px;background:transparent;${FONT}">
  <div style="position:absolute;left:108px;top:270px;width:864px;height:1536px;border-radius:46px;box-shadow:0 0 0 12px #1f2e26,0 0 0 3000px ${BG}"></div>
  <div style="position:absolute;left:0;right:0;top:1836px;display:flex;justify-content:center;align-items:center;gap:16px;color:${INK};font-size:34px;font-weight:700">
    <span style="display:inline-flex;align-items:center;justify-content:center;width:52px;height:52px;border-radius:14px;background:${GREEN};color:#fff;font:italic 44px Georgia,serif;padding-bottom:6px;box-sizing:border-box">m</span>
    모아 캘린더 <span style="font-weight:500;color:#6b7d70;font-size:30px">dwm.brightnetworks.kr</span></div></body>`;
const caption = (a, b) => `<body style="margin:0;width:1080px;height:270px;background:transparent;${FONT}display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;line-height:1.25">
  <div style="font-size:60px;font-weight:800;color:${INK}">${a}</div><div style="font-size:60px;font-weight:800;color:${GREEN}">${b}</div></body>`;
const card = (inner, bg, color) => `<body style="margin:0;width:1080px;height:1920px;background:${bg};color:${color};${FONT}display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">${inner}</body>`;
const mark = (bg, fg) => `<div style="display:inline-flex;align-items:center;justify-content:center;width:150px;height:150px;border-radius:40px;background:${bg};color:${fg};font:italic 130px Georgia,serif;padding-bottom:18px;box-sizing:border-box">m</div>`;
const intro = card(`${mark('#fff', GREEN)}
  <div style="font-size:92px;font-weight:800;margin-top:56px">모아 캘린더</div>
  <div style="font-size:52px;font-weight:600;margin-top:36px;line-height:1.45;opacity:.92">함께 쓰는<br>공유 캘린더 &amp; To Do List</div>`, GREEN, '#fff');
const outro = card(`${mark(GREEN, '#fff')}
  <div style="font-size:76px;font-weight:800;margin-top:60px;line-height:1.3;color:${INK}">링크 하나로 초대하고<br><span style="color:${GREEN}">함께 쓰세요</span></div>
  <div style="margin-top:70px;padding:30px 64px;border-radius:999px;background:${GREEN};color:#fff;font-size:50px;font-weight:800">무료로 시작하기</div>
  <div style="margin-top:44px;font-size:42px;font-weight:600;color:#4d6355">dwm.brightnetworks.kr</div>`, BG, INK);
const captions = {
  calendar: ['가족 · 친구 · 팀 일정을', '한 달력에 모아요'],
  quickadd: ['말하듯 적으면', '일정 등록 끝'],
  switch: ['탭 한 번으로', 'To Do List 모드'],
  add: ['언제까지 · 누가 · 무엇을', '목록으로 정리해요'],
  sort: ['날짜순 · 담당자순', '원하는 대로 정렬'],
  done: ['끝낸 일은', '월별로 모아 보기'],
  board: ['포스트잇 Task Board로', '진행 상황도 함께'],
};
const browser = await chromium.launch();
const shot = async (html, w, h, path, transparent) => {
  const p = await browser.newPage({viewport: {width: w, height: h}});
  await p.setContent(html); await p.waitForTimeout(100);
  await p.screenshot({path, omitBackground: transparent}); await p.close();
};
await shot(frame, 1080, 1920, `${OUT}/frame.png`, true);
await shot(intro, 1080, 1920, `${OUT}/intro.png`, false);
await shot(outro, 1080, 1920, `${OUT}/outro.png`, false);
for (const [k, [a, b]] of Object.entries(captions)) await shot(caption(a, b), 1080, 270, `${OUT}/cap-${k}.png`, true);
await browser.close();
console.log('cards ok');
