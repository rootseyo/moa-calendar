// Customer share page (/s/:token): live refresh of the event list, today marker in workspace timezone, theme.
(() => {
 const root = document.getElementById('cs-root');
 if (!root) return;
 try { const saved = localStorage.getItem('color-scheme'); if (saved === 'dark' || saved === 'light') document.documentElement.setAttribute('data-theme', saved); } catch {}
 const token = root.dataset.token;
 const base = `/s/${encodeURIComponent(token)}`;
 const workspaceTz = root.dataset.timezone || '';
 const todayInWorkspace = () => {
  if (workspaceTz) {
   try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: workspaceTz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
   } catch {}
  }
  if (root.dataset.today) return root.dataset.today;
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
 };
 const markToday = () => {
  const today = todayInWorkspace();
  document.querySelectorAll('.cs-day').forEach(day => {
   const isToday = day.dataset.date === today;
   day.classList.toggle('is-today', isToday);
   const tag = day.querySelector('.cs-today-tag');
   if (tag) tag.hidden = !isToday;
  });
 };
 markToday();
 const live = document.getElementById('cs-live');
 const setLive = state => { if (live) live.dataset.state = state; };
 let refreshing = false, again = false, timer = null;
 async function refresh() {
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
   const params = new URLSearchParams(location.search);
   params.set('m', root.dataset.month);
   const res = await fetch(`${base}/events?${params}`, { cache: 'no-store', credentials: 'omit' });
   if (res.status === 404 || res.status === 410) { location.reload(); return; }
   if (!res.ok) return;
   const html = await res.text();
   const current = document.getElementById('cs-events');
   if (current) {
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const next = holder.querySelector('#cs-events');
    if (next) current.replaceWith(next);
    markToday();
   }
  } catch {} finally {
   refreshing = false;
   if (again) { again = false; refresh(); }
  }
 }
 const schedule = () => { clearTimeout(timer); timer = setTimeout(refresh, 600); };
 let poll = null;
 const startPolling = () => { if (!poll) poll = setInterval(refresh, 60000); };
 if ('EventSource' in window) {
  const source = new EventSource(`${base}/stream`);
  source.addEventListener('open', () => setLive('live'));
  source.addEventListener('change', schedule);
  source.addEventListener('gone', () => { source.close(); location.reload(); });
  source.addEventListener('error', () => {
   setLive('idle');
   if (source.readyState === EventSource.CLOSED) startPolling();
  });
 } else startPolling();
 document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
})();
