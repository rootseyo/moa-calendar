import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { MCP_TOKEN_DAYS, ensureConnectionRoom } from './mcp-tokens.mjs';
import { isLoopback, loadClient, matchesRedirectUri, registerClient } from './mcp-oauth-clients.mjs';
import { renderConsentPage } from './mcp-consent-page.mjs';
import { overLimit } from './rate-limit.mjs';

// OAuth 2.1 authorization server for /mcp: authorization code with PKCE for public clients, rotating refresh tokens.
export const SCOPES = ['calendar:read', 'calendar:write'];
const CODE_SECONDS = 300;
const ACCESS_SECONDS = 3600;
// Two processes of one app may refresh at the same moment; a replay after this window ends the connection.
const REFRESH_REUSE_SECONDS = 60;

const hash = value => createHash('sha256').update(value).digest('hex');
const secret = prefix => prefix + randomBytes(32).toString('base64url');
// Ties the consent page to the account it was drawn for without putting the user id in it.
const accountKey = user => hash(user.id).slice(0, 16);
class OAuthError extends Error {
 constructor(code, message, status = 400) { super(message); Object.assign(this, { code, status }); }
}

export const oauthChallenge = (origin, invalid) => `Bearer realm="Moa Calendar", ${invalid ? 'error="invalid_token", ' : ''}resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${SCOPES.join(' ')}"`;

const documents = origin => {
 const resource = { resource: `${origin}/mcp`, authorization_servers: [origin], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: 'Moa Calendar' };
 return {
  '/.well-known/oauth-protected-resource': resource,
  '/.well-known/oauth-protected-resource/mcp': resource,
  '/.well-known/oauth-authorization-server': {
   issuer: origin,
   authorization_endpoint: `${origin}/oauth/authorize`,
   token_endpoint: `${origin}/oauth/token`,
   registration_endpoint: `${origin}/oauth/register`,
   revocation_endpoint: `${origin}/oauth/revoke`,
   scopes_supported: SCOPES,
   response_types_supported: ['code'],
   response_modes_supported: ['query'],
   grant_types_supported: ['authorization_code', 'refresh_token'],
   token_endpoint_auth_methods_supported: ['none'],
   revocation_endpoint_auth_methods_supported: ['none'],
   code_challenge_methods_supported: ['S256'],
   client_id_metadata_document_supported: true,
   authorization_response_iss_parameter_supported: true,
  },
 };
};

async function readText(req, limit = 16_000) {
 const chunks = [];
 let size = 0;
 for await (const chunk of req) {
  size += chunk.length;
  if (size > limit) throw new OAuthError('invalid_request', 'Request too large', 413);
  chunks.push(Buffer.from(chunk));
 }
 return Buffer.concat(chunks).toString('utf8');
}

function readParams(text) {
 const search = new URLSearchParams(text), params = {};
 for (const [key, value] of search) {
  if (Object.hasOwn(params, key)) throw new OAuthError('invalid_request', `Repeated parameter: ${key}`);
  Object.defineProperty(params, key, { value, enumerable: true });
 }
 return params;
}

function checkResource(value, origin) {
 if (value === undefined) return;
 let href;
 try { href = new URL(value).href.replace(/\/$/, ''); } catch {}
 if (href !== `${origin}/mcp` && href !== origin) throw new OAuthError('invalid_target', 'Unknown resource');
}

// Everything the consent page shows and the approval stores is derived here, from the same query string.
async function readAuthorization(db, query, origin, options) {
 const params = readParams(query);
 const client = await loadClient(db, params.client_id, options);
 if (!client) throw new OAuthError('invalid_client', 'Unknown client');
 if (!matchesRedirectUri(client.redirectUris, params.redirect_uri)) throw new OAuthError('invalid_request', 'Unknown redirect_uri');
 if (params.response_type !== 'code') throw new OAuthError('unsupported_response_type', 'response_type must be code');
 if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.code_challenge || '')) throw new OAuthError('invalid_request', 'PKCE with S256 is required');
 if ((params.state || '').length > 4000) throw new OAuthError('invalid_request', 'state is too long');
 checkResource(params.resource, origin);
 const requested = (params.scope || '').split(' ').filter(Boolean);
 if (requested.length && !requested.some(scope => SCOPES.includes(scope))) throw new OAuthError('invalid_scope', 'Unknown scope');
 return { client, redirectUri: params.redirect_uri, challenge: params.code_challenge, state: params.state, mayWrite: !requested.length || requested.includes('calendar:write') };
}

function returnUrl({ redirectUri, state }, origin, values) {
 const url = new URL(redirectUri);
 for (const [key, value] of Object.entries({ ...values, ...(state === undefined ? {} : { state }), iss: origin })) url.searchParams.set(key, value);
 return url.href;
}

async function decide({ transaction, one }, { user, origin, input, options }) {
 if (typeof input.query !== 'string') throw new OAuthError('invalid_request', 'Missing query');
 const request = await readAuthorization({ one }, input.query, origin, options);
 if (input.access === 'deny') return returnUrl(request, origin, { error: 'access_denied' });
 if (input.access !== 'read' && !(input.access === 'write' && request.mayWrite)) throw new OAuthError('invalid_request', 'Choose the access to allow');
 const code = secret('moa_code_');
 await transaction(async client => {
  await ensureConnectionRoom(client, user.id);
  await client.query('DELETE FROM mcp_oauth_codes WHERE expires_at <= now()');
  await client.query('UPDATE mcp_oauth_clients SET approved_at = now() WHERE id = $1', [request.client.id]);
  await client.query(
   'INSERT INTO mcp_oauth_codes(code_hash, user_id, client_id, client_name, can_write, redirect_uri, code_challenge, expires_at) VALUES($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8))',
   [hash(code), user.id, request.client.id, request.client.name, input.access === 'write', request.redirectUri, request.challenge, CODE_SECONDS]
  );
 });
 return returnUrl(request, origin, { code });
}

async function issueTokens(client, connection) {
 const access = secret('moa_oat_'), refresh = secret('moa_ort_');
 await client.query('DELETE FROM mcp_oauth_tokens WHERE connection_id = $1 AND expires_at <= now()', [connection.id]);
 await client.query(
  "INSERT INTO mcp_oauth_tokens(token_hash, connection_id, kind, expires_at) VALUES($1, $3, 'access', now() + make_interval(secs => $4)), ($2, $3, 'refresh', $5)",
  [hash(access), hash(refresh), connection.id, ACCESS_SECONDS, connection.expires_at]
 );
 return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPES.slice(0, connection.can_write ? 2 : 1).join(' ') };
}

const invalidGrant = () => new OAuthError('invalid_grant', 'The code or token is invalid or has expired');

// Transactions return null for a refused grant, because throwing would roll back the revocation of a replayed one.
async function exchangeCode({ transaction }, params) {
 if (!/^[A-Za-z0-9._~-]{43,128}$/.test(params.code_verifier || '')) throw invalidGrant();
 const challenge = createHash('sha256').update(params.code_verifier).digest('base64url');
 return transaction(async client => {
  const { rows: [code] } = await client.query('SELECT * FROM mcp_oauth_codes WHERE code_hash = $1 FOR UPDATE', [hash(params.code || '')]);
  if (!code || code.client_id !== params.client_id) return null;
  if (code.used_at) {
   if (code.connection_id) await client.query('DELETE FROM mcp_tokens WHERE id = $1', [code.connection_id]);
   return null;
  }
  const { rows: [active] } = await client.query("SELECT 1 FROM mcp_oauth_codes c JOIN users u ON u.id = c.user_id WHERE c.code_hash = $1 AND c.expires_at > now() AND u.status = 'ACTIVE'", [code.code_hash]);
  if (!active || code.code_challenge !== challenge || (params.redirect_uri !== undefined && params.redirect_uri !== code.redirect_uri)) return null;
  const { rows: [connection] } = await client.query(
   'INSERT INTO mcp_tokens(id, client_id, user_id, name, can_write, expires_at) VALUES($1, $2, $3, $4, $5, now() + make_interval(days => $6)) RETURNING id, can_write, expires_at',
   [randomUUID(), code.client_id, code.user_id, code.client_name, code.can_write, MCP_TOKEN_DAYS]
  );
  await client.query('UPDATE mcp_oauth_codes SET used_at = now(), connection_id = $2 WHERE code_hash = $1', [code.code_hash, connection.id]);
  return issueTokens(client, connection);
 });
}

async function refreshTokens({ transaction }, params) {
 return transaction(async client => {
  const { rows: [token] } = await client.query(
   `SELECT t.token_hash, t.used_at, t.used_at < now() - make_interval(secs => $3) AS replayed, m.id, m.can_write, m.expires_at
    FROM mcp_oauth_tokens t JOIN mcp_tokens m ON m.id = t.connection_id JOIN users u ON u.id = m.user_id
    WHERE t.token_hash = $1 AND t.kind = 'refresh' AND m.client_id = $2 AND t.expires_at > now() AND u.status = 'ACTIVE' FOR UPDATE OF t`,
   [hash(params.refresh_token || ''), params.client_id || '', REFRESH_REUSE_SECONDS]
  );
  if (!token) return null;
  if (token.replayed) { await client.query('DELETE FROM mcp_tokens WHERE id = $1', [token.id]); return null; }
  if (!token.used_at) await client.query('UPDATE mcp_oauth_tokens SET used_at = now() WHERE token_hash = $1', [token.token_hash]);
  return issueTokens(client, token);
 });
}

// Requests made by apps, not by a signed-in browser. Returns false for any other path.
export async function handleOAuthClient({ req, res, path, origin, one, run, transaction }) {
 const send = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers }); res.end(data === undefined || req.method === 'HEAD' ? undefined : JSON.stringify(data)); return true; };
 const document = documents(origin)[path];
 if (document) return ['GET', 'HEAD'].includes(req.method) ? send(200, document) : send(405, { error: 'invalid_request' }, { Allow: 'GET, HEAD' });
 if (!['/oauth/token', '/oauth/register', '/oauth/revoke'].includes(path)) return false;
 if (req.method !== 'POST') return send(405, { error: 'invalid_request' }, { Allow: 'POST' });
 try {
  const address = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || '');
  const registering = path === '/oauth/register';
  // claude.ai and similar services reach us from few addresses on behalf of many people, hence the generous token limit.
  if (registering ? overLimit(`register:${address}`, { max: 30, windowMs: 3_600_000 }) : overLimit(`token:${address}`, { max: 600 })) return send(429, { error: 'temporarily_unavailable' }, { 'Retry-After': registering ? '3600' : '60' });
  const text = await readText(req);
  if (registering) {
   let input;
   try { input = JSON.parse(text); } catch { throw new OAuthError('invalid_client_metadata', 'Expected JSON'); }
   const client = await registerClient({ one, run }, input);
   if (!client) throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be https or loopback http URLs');
   return send(201, { client_id: client.id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: client.name, redirect_uris: client.redirectUris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });
  }
  const params = readParams(text);
  if (path === '/oauth/revoke') {
   // Ends the whole connection. An unknown token is also a success (RFC 7009).
   if (params.token) await run('DELETE FROM mcp_tokens WHERE id = (SELECT connection_id FROM mcp_oauth_tokens WHERE token_hash = $1)', hash(params.token));
   return send(200, {});
  }
  checkResource(params.resource, origin);
  const exchange = { authorization_code: exchangeCode, refresh_token: refreshTokens }[Object.hasOwn(params, 'grant_type') && ['authorization_code', 'refresh_token'].includes(params.grant_type) ? params.grant_type : ''];
  if (!exchange) throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
  const tokens = await exchange({ transaction }, params);
  if (!tokens) throw invalidGrant();
  return send(200, tokens);
 } catch (error) {
  if (error instanceof OAuthError) return send(error.status, { error: error.code, error_description: error.message });
  console.error('MCP_OAUTH_ERROR:', path, error.message);
  return send(error.status === 503 ? 503 : 500, { error: 'server_error' });
 }
}

// The browser side: the consent page and the person's decision. Runs after the same-origin check.
export async function handleOAuthConsent({ req, res, url, origin, user, providers, language, one, transaction, options }) {
 const page = (status, data) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow', Vary: 'Cookie, Accept-Language' }); res.end(req.method === 'HEAD' ? undefined : renderConsentPage({ language, ...data })); };
 const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
 const failure = error => {
  if (!(error instanceof OAuthError)) throw error;
  return { invalid_client: 'client' }[error.code] || 'request';
 };
 if (['GET', 'HEAD'].includes(req.method)) {
  // Signing in comes first, so that only members can make the server fetch an app's metadata.
  if (!user) return page(200, { view: 'login', providers, next: url.pathname + url.search });
  if (overLimit(`consent:${user.id}`, { max: 60 })) return page(429, { view: 'error', reason: 'busy' });
  try {
   const request = await readAuthorization({ one }, url.search, origin, options);
   return page(200, { view: 'consent', userName: user.name, account: accountKey(user), client: request.client, mayWrite: request.mayWrite, returnHost: new URL(request.redirectUri).hostname, local: isLoopback(request.redirectUri) });
  } catch (error) { return page(400, { view: 'error', reason: failure(error) }); }
 }
 if (req.method !== 'POST') return json(405, { error: 'request' });
 if (!user) return json(401, { error: 'login' });
 if (overLimit(`consent:${user.id}`, { max: 60 })) return json(429, { error: 'busy' });
 try {
  let input;
  try { input = JSON.parse(await readText(req)) || {}; } catch (error) { if (error instanceof OAuthError) throw error; throw new OAuthError('invalid_request', 'Expected JSON'); }
  // The page was drawn for one account; another tab may have switched since.
  if (input.account !== accountKey(user)) return json(409, { error: 'account' });
  return json(200, { redirect: await decide({ transaction, one }, { user, origin, input, options }) });
 } catch (error) {
  if (error.status === 400 && !(error instanceof OAuthError)) return json(400, { error: 'limit' });
  return json(400, { error: failure(error) });
 }
}
