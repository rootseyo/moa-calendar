import { SESSION_TTL_MS } from './session-policy.mjs';
import { detectEnvironment } from './schedule-shares.mjs';

const cleanAgent = value => String(value || '').slice(0, 500);

export async function createSession({ run }, { tokenHash, userId, userAgent, now = Date.now() }) {
  await run(
    'INSERT INTO sessions(token, user_id, expires, user_agent, last_used_at) VALUES($1, $2, $3, $4, now())',
    tokenHash, userId, now + SESSION_TTL_MS, cleanAgent(userAgent)
  );
}

// Returns false when the session was revoked or expired in the meantime; it is never recreated.
export async function extendSession({ run }, { tokenHash, userAgent, now = Date.now() }) {
  // The Android widget shares the app's session but sends a bare HTTP client agent; keep the browser's.
  const agent = /^(Dalvik|okhttp)\b/i.test(userAgent || '') ? '' : cleanAgent(userAgent);
  const result = await run(
    "UPDATE sessions SET expires = $1, last_used_at = now(), user_agent = COALESCE(NULLIF($2, ''), user_agent) WHERE token = $3 AND expires > $4",
    now + SESSION_TTL_MS, agent, tokenHash, now
  );
  return result.rowCount > 0;
}

export async function listLoginSessions({ all }, { userId, currentToken, now = Date.now() }) {
  const rows = await all(
    'SELECT token, user_agent, created_at, last_used_at FROM sessions WHERE user_id = $1 AND expires > $2 ORDER BY (token = $3) DESC, COALESCE(last_used_at, created_at) DESC, token',
    userId, now, currentToken
  );
  return rows.map(row => ({
    // Hash of the cookie value: identifies the session but cannot be used to sign in.
    id: row.token,
    ...detectEnvironment(row.user_agent),
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    is_current: row.token === currentToken,
  }));
}

export async function revokeLoginSession({ transaction }, { userId, token }) {
  return transaction(async client => {
    const { rows } = await client.query('DELETE FROM sessions WHERE token = $1 AND user_id = $2 RETURNING token', [token, userId]);
    if (rows.length) await client.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND session_token = $2', [userId, token]);
    return rows.map(row => row.token);
  });
}

// Also drops push subscriptions with no known session: they may belong to a lost device.
export async function revokeOtherLoginSessions({ transaction }, { userId, currentToken }) {
  return transaction(async client => {
    const { rows } = await client.query('DELETE FROM sessions WHERE user_id = $1 AND token <> $2 RETURNING token', [userId, currentToken]);
    await client.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND session_token IS DISTINCT FROM $2', [userId, currentToken]);
    return rows.map(row => row.token);
  });
}

export async function deleteExpiredSessions({ run }, now = Date.now()) {
  return (await run('DELETE FROM sessions WHERE expires <= $1', now)).rowCount;
}

export function startSessionCleanup({ run }, intervalMs = 24 * 60 * 60 * 1000) {
  const clean = () => deleteExpiredSessions({ run }).catch(e => console.warn('Expired session cleanup failed:', e.message));
  clean();
  const timer = setInterval(clean, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
