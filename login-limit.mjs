// Limits on password sign-in, sign-up and reset requests, kept in memory.
const WINDOW_MS = 15 * 60_000;
const MAX_ENTRIES = 50_000;
export const LIMITS = {
 // One place guessing one account's password. Other places can still sign in to that account.
 loginPair: 8,
 // One place trying many accounts. Generous, because an office can share an address.
 loginAddress: 50,
 // Many places guessing one account.
 loginEmail: 100,
 registerAddress: 20,
 resetEmail: 8,
 resetAddress: 20,
};

export function createAttemptLimiter() {
 const entries = new Map();
 const live = (key, now) => { const entry = entries.get(key); return entry && now < entry.until ? entry : null; };
 // Counts the attempt before the password is checked, so parallel guesses cannot slip past the limit.
 // `counters` maps a limit's name to what it counts. Returns null when any limit is reached.
 return function attempt(counters, now = Date.now()) {
  const keys = Object.entries(counters).map(([name, value]) => [`${name}:${value}`, LIMITS[name]]);
  if (keys.some(([key, max]) => (live(key, now)?.count || 0) >= max)) return null;
  // Every entry lasts equally long, so the oldest ones come first.
  for (const [key, entry] of entries) { if (now < entry.until && entries.size < MAX_ENTRIES) break; entries.delete(key); }
  const counted = keys.map(([key]) => {
   let entry = live(key, now);
   if (!entry) { entries.delete(key); entries.set(key, entry = { until: now + WINDOW_MS, count: 0 }); }
   entry.count++;
   return entry;
  });
  // A successful sign-in was not a guess.
  return { forgive() { for (const entry of counted) entry.count--; } };
 };
}
