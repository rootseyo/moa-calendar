// Scrolling past the end of the month view opens the next month; past the start, the previous one.
// Only a gesture that begins at the edge counts, so ordinary scrolling and its momentum never change the month.
const WHEEL_DISTANCE = 160;
const WHEEL_PAUSE = 180; // A quiet gap this long means the previous wheel gesture, momentum included, has ended.
const WHEEL_REST = 400; // Resting this long at the edge is what makes the next scroll a deliberate month change.
const WHEEL_FORGET = 700;
export const TOUCH_DISTANCE = 90;
const TOUCH_HINT = 24;

export function createWheelGesture() {
 let last = -Infinity, sum = 0, dir = 0, armed = false, locked = false;
 // Returns {dir, progress, commit}, or null when this wheel event is not a month change.
 return ({ delta, time, atEdge }) => {
  if (!delta) return null;
  const gap = time - last, nextDir = delta > 0 ? 1 : -1;
  last = time;
  if (locked && gap <= WHEEL_PAUSE) return null;
  const rested = gap > (locked ? WHEEL_PAUSE : WHEEL_REST);
  locked = false;
  if (nextDir !== dir || gap > WHEEL_FORGET || (rested && !armed)) {
   dir = nextDir; sum = 0; armed = atEdge(dir);
  }
  if (!armed) return null;
  if (!atEdge(dir)) { armed = false; return null; }
  sum += Math.abs(delta);
  if (sum < WHEEL_DISTANCE) return { dir, progress: sum / WHEEL_DISTANCE, commit: false };
  sum = 0; armed = false; locked = true;
  return { dir, progress: 1, commit: true };
 };
}

// startEdges says which edges the page was resting on when the finger went down.
export function readTouchPull({ dx, dy, startEdges }) {
 const dir = dy < 0 ? 1 : -1, distance = Math.abs(dy);
 if (distance < TOUCH_HINT || Math.abs(dx) > distance || !startEdges[dir]) return null;
 return { dir, progress: Math.min(1, distance / TOUCH_DISTANCE), ready: distance >= TOUCH_DISTANCE };
}

/**
 * isActive(): the month view is on screen and nothing covers it.
 * getSection(): the calendar column when it scrolls by itself, or null when the whole page scrolls.
 * getLabel(dir): name of the month that would open. onMove(dir): open it.
 */
export function initMonthScroll({ isActive, getSection, getLabel, onMove }) {
 const wheel = createWheelGesture();
 let touch = null, hint = null, hideTimer = 0;

 const edges = section => {
  const el = section || document.scrollingElement;
  const height = section ? section.clientHeight : window.innerHeight;
  return { '-1': el.scrollTop <= 1, 1: el.scrollTop + height >= el.scrollHeight - 4 };
 };
 // Passive wheel events can arrive after the browser has already scrolled, so an edge reached by this very
 // movement must not look like an edge the page was resting on.
 let seenScroller = null, seenTop = 0, scrolledAt = -Infinity;
 document.addEventListener('scroll', e => {
  const el = getSection() || document.scrollingElement;
  if (e.target !== el && e.target !== document) return;
  seenScroller = el; seenTop = el.scrollTop; scrolledAt = performance.now();
 }, { passive: true, capture: true });
 const isMoving = (section, time) => {
  const el = section || document.scrollingElement;
  const moved = (seenScroller === el ? seenTop : 0) !== el.scrollTop;
  seenScroller = el; seenTop = el.scrollTop;
  return moved || scrolledAt > time - 100;
 };
 const inScope = (target, section) => {
  if (!(target instanceof Element) || target.closest('dialog,input,textarea,select')) return false;
  const root = section || document.querySelector('.workspace-body');
  if (!root?.contains(target)) return false;
  // Lists that scroll by themselves keep their own scrolling.
  for (let el = target; el && el !== root; el = el.parentElement) {
   if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return false;
  }
  return true;
 };
 const hideHint = () => { clearTimeout(hideTimer); hint?.classList.remove('is-visible', 'is-ready'); };
 const showHint = (dir, progress, ready) => {
  if (!hint) {
   hint = document.createElement('div');
   hint.className = 'month-scroll-hint';
   hint.setAttribute('aria-hidden', 'true');
   document.body.append(hint);
  }
  hint.textContent = `${dir > 0 ? '↓' : '↑'} ${getLabel(dir)}`;
  hint.dataset.direction = dir > 0 ? 'next' : 'prev';
  hint.style.setProperty('--progress', progress);
  hint.classList.toggle('is-ready', ready);
  hint.classList.add('is-visible');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(hideHint, 900);
 };
 const move = dir => {
  hideHint();
  onMove(dir);
  (getSection() || document.scrollingElement).scrollTo({ top: 0, behavior: 'instant' });
  if (!matchMedia('(prefers-reduced-motion:reduce)').matches) {
   document.querySelector('#calendar')?.animate([{ opacity: 0, transform: `translateY(${dir * 24}px)` }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'ease-out' });
  }
 };

 document.addEventListener('wheel', e => {
  if (e.ctrlKey || e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || !isActive()) return;
  const section = getSection();
  if (!inScope(e.target, section)) return;
  const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1;
  const moving = isMoving(section, e.timeStamp);
  const result = wheel({ delta: e.deltaY * unit, time: e.timeStamp, atEdge: dir => !moving && edges(section)[dir] });
  if (result?.commit) move(result.dir);
  else if (result) showHint(result.dir, result.progress, false);
 }, { passive: true });

 document.addEventListener('touchstart', e => {
  touch = null; hideHint();
  if (e.touches.length !== 1 || !isActive()) return;
  const section = getSection();
  if (!inScope(e.target, section)) return;
  touch = { x: e.touches[0].clientX, y: e.touches[0].clientY, startEdges: edges(section), pull: null };
 }, { passive: true });
 document.addEventListener('touchmove', e => {
  if (!touch) return;
  if (e.touches.length !== 1) { touch = null; hideHint(); return; }
  const { clientX, clientY } = e.touches[0];
  touch.pull = readTouchPull({ dx: clientX - touch.x, dy: clientY - touch.y, startEdges: touch.startEdges });
  if (touch.pull) showHint(touch.pull.dir, touch.pull.progress, touch.pull.ready);
  else hideHint();
 }, { passive: true });
 document.addEventListener('touchend', () => {
  const pull = touch?.pull;
  touch = null; hideHint();
  if (pull?.ready && isActive()) move(pull.dir);
 }, { passive: true });
 document.addEventListener('touchcancel', () => { touch = null; hideHint(); }, { passive: true });
}
