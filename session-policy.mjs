// Login lifetime. Browsers (Chrome) cap cookie lifetime at 400 days, so this is the longest a login can last
// without being used. Every active day pushes the expiry forward again, so regular users stay signed in.
const DAY_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 400 * DAY_MS;
export const SESSION_TTL_SECONDS = SESSION_TTL_MS / 1000;
export const SESSION_RENEW_INTERVAL_MS = DAY_MS;

// Renews at most once a day per session to avoid a database write on every request.
export function shouldRenewSession(expires, now = Date.now()) {
  const remaining = Number(expires) - now;
  return remaining > 0 && remaining <= SESSION_TTL_MS - SESSION_RENEW_INTERVAL_MS;
}
