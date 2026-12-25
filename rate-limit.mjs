// Fixed-window counter in memory. Returns true once `key` goes past `max` calls in the window.
const recent = new Map();
export function overLimit(key, { max = 120, windowMs = 60_000, now = Date.now() } = {}) {
 const entry = recent.get(key);
 if (!entry || now >= entry.until) {
  if (recent.size > 5000) for (const [id, value] of recent) if (now >= value.until) recent.delete(id);
  recent.set(key, { until: now + windowMs, count: 1 });
  return false;
 }
 return ++entry.count > max;
}
