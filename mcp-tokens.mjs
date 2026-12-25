import { createHash, randomBytes, randomUUID } from 'node:crypto';

export const MCP_TOKEN_DAYS = 365;
export const MCP_TOKEN_LIMIT = 10;
const PREFIX = 'moa_mcp_';
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export async function listMcpTokens({ all }, userId) {
  return all('SELECT id, name, can_write, client_id IS NOT NULL AS oauth, created_at, last_used_at, expires_at FROM mcp_tokens WHERE user_id = $1 AND expires_at > now() ORDER BY created_at DESC, id', userId);
}

// Locks the user, so parallel requests cannot pass the limit together.
export async function ensureConnectionRoom(client, userId) {
  await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
  await client.query('DELETE FROM mcp_tokens WHERE user_id = $1 AND expires_at <= now()', [userId]);
  const { rows: [{ count }] } = await client.query('SELECT count(*)::int AS count FROM mcp_tokens WHERE user_id = $1', [userId]);
  if (count >= MCP_TOKEN_LIMIT) fail(400, `AI 연결은 최대 ${MCP_TOKEN_LIMIT}개까지 만들 수 있어요. 쓰지 않는 연결을 먼저 해제해 주세요.`);
}

// The token itself is returned once, here; afterwards only its hash exists.
export async function createMcpToken({ transaction }, { userId, name, canWrite }) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > 50 || /[\x00-\x1f\x7f]/.test(cleanName)) fail(400, '연결 이름은 1~50자로 입력해 주세요.');
  if (typeof canWrite !== 'boolean') fail(400, '권한을 선택해 주세요.');
  const token = PREFIX + randomBytes(32).toString('base64url');
  return transaction(async client => {
    await ensureConnectionRoom(client, userId);
    const { rows: [row] } = await client.query(
      'INSERT INTO mcp_tokens(id, token_hash, user_id, name, can_write, expires_at) VALUES($1, $2, $3, $4, $5, now() + make_interval(days => $6)) RETURNING id, name, can_write, created_at, last_used_at, expires_at',
      [randomUUID(), hash(token), userId, cleanName, canWrite, MCP_TOKEN_DAYS]
    );
    return { ...row, token };
  });
}

export async function revokeMcpToken({ run }, { userId, id }) {
  const result = await run('DELETE FROM mcp_tokens WHERE id = $1 AND user_id = $2', id, userId);
  if (!result.rowCount) fail(404, '연결을 찾을 수 없습니다.');
}

// Resolves an Authorization header to { user, canWrite, tokenId }, or null.
export async function authenticateMcp({ one, run }, authorization) {
  const token = /^Bearer (moa_(?:mcp|oat)_[A-Za-z0-9_-]{43})$/i.exec(authorization || '')?.[1];
  if (!token) return null;
  const row = await one(
    `SELECT t.id, t.can_write, t.user_id FROM mcp_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.expires_at > now() AND u.status = 'ACTIVE' AND (t.token_hash = $1
      OR t.id = (SELECT connection_id FROM mcp_oauth_tokens WHERE token_hash = $1 AND kind = 'access' AND expires_at > now()))`,
    hash(token)
  );
  if (!row) return null;
  await run("UPDATE mcp_tokens SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')", row.id);
  const user = await one('SELECT * FROM users WHERE id = $1', row.user_id);
  return user ? { user, canWrite: row.can_write, tokenId: row.id } : null;
}
