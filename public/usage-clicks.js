// Counts which features are clicked, for the admin's daily totals.
// Only the names below are ever sent: no titles, addresses, calendars or who clicked.
export const MAX_CLICKS_PER_REPORT = 500;

// The first matching selector wins, so specific ones come before general ones.
const CLICKS = [
 ['event_create', '#new-event,#mobile-create-event,#agenda-add,#mobile-day-add'],
 ['quick_add_open', '#quick-add-toggle'],
 ['quick_add_save', '#quick-add-submit'],
 ['event_save', '#event-form [type=submit]'],
 ['event_edit', '#event-view-edit'],
 ['event_copy', '#event-view-copy,#copy-event'],
 ['event_delete', '#delete-event'],
 ['event_more_fields', '#event-more-toggle'],
 ['event_rsvp', '[data-rsvp-status]'],
 ['event_reaction', '#event-reactions-bar button'],
 ['event_comment', '#event-comment-submit'],
 ['money_add', '#event-money-toggle'],
 ['money_settle', '#event-money-settle'],
 ['money_summary', '[data-money-filter]'],
 ['money_event', '[data-money-event]'],
 ['todo_check', '[data-todo-check],[data-monthly-check]'],
 ['event_open', '[data-event],[data-agenda],[data-todo-open]'],
 ['dday_open', '[data-dday-widget]'],
 ['monthly_item_add', '#add-monthly-item'],
 ['monthly_item_open', '[data-monthly-item]'],
 ['view_day', '[data-view=day]'],
 ['view_week', '[data-view=week]'],
 ['view_month', '[data-view=month]'],
 ['today', '#today'],
 ['period_move', '#prev,#next'],
 ['free_slots', '#toggle-free-slots'],
 ['assignee_view', '#toggle-assignee-lanes'],
 ['search_result', '[data-search-event],[data-search-monthly]'],
 ['search', '#event-search,#mobile-search-trigger'],
 // The element around the whole app has data-workspace-mode too, so only buttons count.
 ['space_calendar', 'button[data-workspace-mode=calendar]'],
 ['space_todo', 'button[data-workspace-mode=todo]'],
 ['space_board', 'button[data-workspace-mode=board]'],
 ['space_wiki', 'button[data-workspace-mode=wiki],#agenda-wiki'],
 ['inbox', '#open-inbox-sidebar-btn,#topbar-inbox-trigger,#mobile-inbox-trigger'],
 ['task_card_add', '#task-board-new-card-btn'],
 ['task_card_open', '[data-task-id]'],
 ['calendar_show_hide', '[data-toggle-cal]'],
 ['calendar_select', '[data-calendar],[data-more-calendar]'],
 ['calendar_color', '[data-color-cal-id],[data-choose-color]'],
 ['calendar_create', '#new-calendar,#first-calendar,[data-settings-create],[data-onboarding-template]'],
 ['calendar_manage', '[data-manage-cal],[data-management-calendar]'],
 ['invite_open', '#share'],
 ['invite_create', '#make-invite,#details-make-invite-btn'],
 ['customer_link', '#open-customer-links-btn,#customer-link-new'],
 ['schedule_share_open', '#open-schedule-share-btn,[data-mobile-action=schedule-share]'],
 ['schedule_share_create', '#submit-create-share'],
 ['poll_open', '#open-poll-btn'],
 ['poll_create', '#poll-submit-btn'],
 ['settings_ai', '[data-settings-section=ai]'],
 ['settings_calendars', '[data-settings-section=calendars]'],
 ['settings_icloud', '[data-settings-section=icloud]'],
 ['settings_google', '[data-settings-section=google]'],
 ['settings_migrate', '[data-settings-section=migrate]'],
 ['settings_workspaces', '[data-settings-section=workspaces]'],
 ['settings_account', '[data-settings-section=account],#mobile-profile-trigger'],
 ['settings_preferences', '[data-settings-section=preferences]'],
 ['settings_sessions', '[data-settings-section=sessions],#mobile-sessions-trigger'],
 ['settings_open', '#sidebar-settings-trigger,#desktop-settings-trigger,#mobile-more-trigger'],
 ['ai_copy', '[data-ai-copy]'],
 ['feedback', '#calendar-feedback-btn,#mobile-feedback-trigger,#settings-feedback-btn'],
 ['donate', '.site-donate'],
 ['day_select', '[data-date],[data-date-cell]'],
 ['other', 'button,a[href]'],
];
const FEATURES = new Set(CLICKS.map(([name]) => name));
export const usageFeatures = [...FEATURES];
export const isUsageFeature = name => FEATURES.has(name);
export const featureFor = target => typeof target?.closest === 'function' ? CLICKS.find(([, selector]) => target.closest(selector))?.[0] || null : null;

// isActive: whether to count right now (signed in, not trying the demo). isMobile: which layout is on screen.
export function startUsageClicks({ isActive, isMobile, send, storage, doc = document, win = window, interval = 60_000, today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Seoul' }) }) {
 let counts = new Map();
 const add = name => { if (name && isActive()) counts.set(name, Math.min((counts.get(name) || 0) + 1, MAX_CLICKS_PER_REPORT)); };
 // Lets the totals tell "one person clicked 50 times" from "50 people clicked" without an identifier.
 const firstToday = names => {
  const day = today();
  let seen = [];
  try { const saved = JSON.parse(storage.getItem('moa_usage_day')); if (saved?.day === day && Array.isArray(saved.seen)) seen = saved.seen; } catch {}
  const first = names.filter(name => !seen.includes(name));
  if (first.length) try { storage.setItem('moa_usage_day', JSON.stringify({ day, seen: [...seen, ...first] })); } catch { return []; }
  return first;
 };
 const flush = () => {
  if (!counts.size) return;
  const clicks = Object.fromEntries(counts);
  counts = new Map();
  send({ device: isMobile() ? 'mobile' : 'desktop', clicks, first: firstToday(Object.keys(clicks)) });
 };
 // Capture phase, because some handlers stop the event. Clicks made by scripts are not people.
 doc.addEventListener('click', event => { if (event.isTrusted) add(featureFor(event.target)); }, true);
 doc.addEventListener('change', event => { if (event.isTrusted && event.target.id === 'settings-mobile-navigation') { const name = `settings_${event.target.value}`; add(isUsageFeature(name) ? name : null); } }, true);
 doc.addEventListener('visibilitychange', () => { if (doc.visibilityState === 'hidden') flush(); });
 win.addEventListener('pagehide', flush);
 win.setInterval(flush, interval);
 return { flush };
}
