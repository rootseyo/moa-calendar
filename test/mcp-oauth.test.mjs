import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { PGlite } from '@electric-sql/pglite';

const origin = 'https://calendar.example';
process.env.APP_URL = origin;
// Never connected: db.query is replaced with an in-memory PGlite below.
process.env.DATABASE_URL = 'postgres://postgres@localhost:1/pglite_placeholder';
const { handleRequest, db, oauthOptions } = await import('../server.mjs');
const { isMetadataUrl, isPublicAddress, isValidRedirectUri, matchesRedirectUri } = await import('../mcp-oauth-clients.mjs');
const { consentCopy, renderConsentPage } = await import('../mcp-consent-page.mjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const s256 = value => createHash('sha256').update(value).digest('base64url');
const verifier = 'v'.repeat(50);
const METADATA = 'https://ai.example/oauth/client.json';
const CALLBACK = 'https://ai.example/callback';
let pg, fetched = [];
oauthOptions.fetchMetadata = async url => {
 fetched.push(url);
 if (url.includes('impostor')) return { client_id: METADATA, client_name: 'X', redirect_uris: [CALLBACK] };
 if (url.includes('down')) throw new Error('unreachable');
 return { client_id: url, client_name: 'Test <AI>', redirect_uris: [CALLBACK, 'http://localhost/callback'] };
};

async function http(path, { method = 'GET', raw, headers = {} } = {}) {
 const req = Readable.from(raw !== undefined ? [raw] : []);
 Object.assign(req, { method, url: path, headers });
 const res = { headers: {}, status: 200, text: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, write(c) { this.text += c; }, end(c) { this.text += c || ''; },
  writeHead(status, extra = {}) { this.status = status; this.headersSent = true; for (const [k, v] of Object.entries(extra)) this.setHeader(k, v); } };
 await handleRequest(req, res);
 let data; try { data = JSON.parse(res.text); } catch {}
 return { status: res.status, headers: res.headers, text: res.text, data };
}
const query = (extra = {}) => `?${new URLSearchParams(Object.fromEntries(Object.entries({ response_type: 'code', client_id: METADATA, redirect_uri: CALLBACK, code_challenge: s256(verifier), code_challenge_method: 'S256', state: 'st&te', scope: 'calendar:read calendar:write', resource: `${origin}/mcp`, ...extra }).filter(([, v]) => v !== undefined)))}`;
const view = (search, user = 'amy', headers = {}) => http(`/oauth/authorize${search}`, { headers: { cookie: user ? `session=${user}` : '', 'accept-language': 'en', ...headers } });
const decide = (search, access = 'write', user = 'amy', extra = {}) => http('/oauth/authorize', { method: 'POST', raw: JSON.stringify({ query: search, access, account: hash(user || '').slice(0, 16), ...extra }), headers: { origin, cookie: user ? `session=${user}` : '' } });
const form = (path, params) => http(path, { method: 'POST', raw: new URLSearchParams(params).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } });
const codeOf = response => new URL(response.data.redirect).searchParams.get('code');
const exchange = (code, extra = {}) => form('/oauth/token', { grant_type: 'authorization_code', code, client_id: METADATA, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${origin}/mcp`, ...extra });
const refresh = (refresh_token, client_id = METADATA) => form('/oauth/token', { grant_type: 'refresh_token', refresh_token, client_id });
const mcp = token => http('/mcp', { method: 'POST', raw: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), headers: token ? { authorization: `Bearer ${token}` } : {} });
const connect = async (access = 'write') => (await exchange(codeOf(await decide(query(), access)))).data;
const count = async table => (await pg.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;

before(async () => {
 pg = new PGlite();
 const dir = new URL('../db/', import.meta.url);
 for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(readFileSync(new URL(file, dir), 'utf8'));
 db.query = async (sql, values) => { const r = await pg.query(sql, values); return { rows: r.rows, rowCount: r.affectedRows || r.rows.length }; };
 db.connect = async () => ({ query: db.query, release() {} });
 for (const id of ['amy', 'bob']) {
  await pg.query('INSERT INTO users(id,name) VALUES($1,$2)', [id, `${id} <b>`]);
  await pg.query('INSERT INTO sessions(token,user_id,expires) VALUES($1,$2,$3)', [hash(id), id, Date.now() + 390 * 86_400_000]);
 }
});
beforeEach(() => pg.exec('DELETE FROM mcp_oauth_codes; DELETE FROM mcp_tokens'));
after(async () => { await pg.close(); await db.end(); });

test('an app can discover where and how to sign in', async () => {
 const denied = await mcp();
 assert.equal(denied.status, 401);
 const resourceUrl = /resource_metadata="([^"]+)"/.exec(denied.headers['www-authenticate'])[1];
 const resource = (await http(new URL(resourceUrl).pathname)).data;
 assert.deepEqual([resource.resource, resource.authorization_servers], [`${origin}/mcp`, [origin]]);
 const server = (await http('/.well-known/oauth-authorization-server')).data;
 assert.equal(server.issuer, origin);
 assert.deepEqual(server.code_challenge_methods_supported, ['S256']);
 assert.ok(server.client_id_metadata_document_supported && server.authorization_response_iss_parameter_supported);
 assert.match((await mcp('nope')).headers['www-authenticate'], /error="invalid_token"/);
});

test('a person signs in, approves, and the app gets working tokens', async () => {
 const search = query();
 fetched = [];
 const login = await view(search, null);
 assert.match(login.text, /id="login"/);
 assert.deepEqual(fetched, [], 'nothing is fetched for a visitor who is not signed in');
 const page = await view(search);
 assert.match(page.text, /id="consent"/);
 assert.ok(page.text.includes('Test &lt;AI&gt;') && page.text.includes('amy &lt;b&gt;') && !page.text.includes('<AI>') && page.text.includes('ai.example'));
 assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/);

 const redirect = new URL((await decide(search)).data.redirect);
 assert.equal(redirect.origin + redirect.pathname, CALLBACK);
 assert.deepEqual([redirect.searchParams.get('state'), redirect.searchParams.get('iss')], ['st&te', origin]);
 const tokens = await exchange(redirect.searchParams.get('code'));
 assert.equal(tokens.status, 200);
 assert.deepEqual([tokens.data.token_type, tokens.data.expires_in, tokens.data.scope], ['Bearer', 3600, 'calendar:read calendar:write']);
 assert.equal((await mcp(tokens.data.access_token)).data.result.tools.length, 5);
 assert.equal((await mcp(tokens.data.refresh_token)).status, 401, 'a refresh token is not an access token');
 const { data: { tokens: [listed] } } = await http('/api/me/mcp-tokens', { headers: { cookie: 'session=amy' } });
 assert.deepEqual([listed.name, listed.oauth, listed.can_write], ['Test <AI>', true, true]);
 const stored = JSON.stringify((await pg.query('SELECT * FROM mcp_oauth_tokens')).rows) + JSON.stringify((await pg.query('SELECT * FROM mcp_oauth_codes')).rows);
 for (const secret of [tokens.data.access_token, tokens.data.refresh_token, redirect.searchParams.get('code')]) assert.ok(!stored.includes(secret));
});

test('the person decides how much access to give', async () => {
 const tokens = await connect('read');
 assert.equal(tokens.scope, 'calendar:read');
 assert.equal((await mcp(tokens.access_token)).data.result.tools.length, 2);
 const readOnly = query({ scope: 'calendar:read' });
 assert.ok(!(await view(readOnly)).text.includes('value="write"'));
 assert.equal((await decide(readOnly, 'write')).status, 400);
 const denied = new URL((await decide(query(), 'deny')).data.redirect);
 assert.deepEqual([denied.searchParams.get('error'), denied.searchParams.get('code')], ['access_denied', null]);
});

test('invalid requests stay on our page and never redirect', async () => {
 for (const extra of [{ client_id: undefined }, { client_id: 'unknown' }, { client_id: 'https://ai.example/impostor.json' }, { client_id: 'https://ai.example/down.json' }, { redirect_uri: 'https://evil.example/callback' }, { redirect_uri: `${CALLBACK}/x` }, { redirect_uri: undefined },
  { response_type: 'token' }, { code_challenge: undefined }, { code_challenge_method: 'plain' }, { resource: 'https://other.example/mcp' }, { scope: 'admin' }]) {
  const page = await view(query(extra));
  assert.deepEqual([page.status, page.headers.location], [400, undefined], JSON.stringify(extra));
  assert.ok(!page.text.includes('id="consent"'));
  assert.equal((await decide(query(extra))).status, 400, JSON.stringify(extra));
 }
 // A repeated parameter could show one app and approve another.
 assert.equal((await view(`${query()}&client_id=other`)).status, 400);
 assert.equal(await count('mcp_oauth_codes'), 0);
});

test('approval needs the same signed-in account and our own page', async () => {
 assert.equal((await decide(query(), 'write', null)).status, 401);
 assert.equal((await decide(query(), 'write', 'bob', { account: hash('amy').slice(0, 16) })).data.error, 'account');
 const foreign = await http('/oauth/authorize', { method: 'POST', raw: JSON.stringify({ query: query(), access: 'write', account: hash('amy').slice(0, 16) }), headers: { origin: 'https://evil.example', cookie: 'session=amy' } });
 assert.equal(foreign.status, 403);
 assert.equal(await count('mcp_oauth_codes'), 0);
});

test('a code works once, for its own app, verifier and address', async () => {
 for (const extra of [{ code_verifier: 'w'.repeat(50) }, { client_id: 'other' }, { redirect_uri: 'https://evil.example/' }, { code_verifier: '' }]) {
  assert.equal((await exchange(codeOf(await decide(query())), extra)).data.error, 'invalid_grant', JSON.stringify(extra));
 }
 assert.equal((await exchange('moa_code_unknown')).data.error, 'invalid_grant');
 const expired = codeOf(await decide(query()));
 await pg.query("UPDATE mcp_oauth_codes SET expires_at=now()-interval '1 second'");
 assert.equal((await exchange(expired)).data.error, 'invalid_grant');

 const code = codeOf(await decide(query()));
 const { data: tokens } = await exchange(code);
 assert.equal((await mcp(tokens.access_token)).status, 200);
 assert.equal((await exchange(code)).data.error, 'invalid_grant');
 assert.equal((await mcp(tokens.access_token)).status, 401, 'a replayed code ends the connection');
});

test('refresh tokens rotate, and a stolen one ends the connection', async () => {
 const first = await connect();
 const second = (await refresh(first.refresh_token)).data;
 assert.notEqual(second.refresh_token, first.refresh_token);
 assert.equal((await mcp(second.access_token)).status, 200);
 // Two processes refreshing at the same moment both keep working.
 const twin = (await refresh(first.refresh_token)).data;
 assert.equal((await mcp(twin.access_token)).status, 200);
 assert.equal((await refresh(second.refresh_token, 'other')).data.error, 'invalid_grant');
 assert.equal((await refresh(second.access_token)).data.error, 'invalid_grant');
 await pg.query("UPDATE mcp_oauth_tokens SET used_at=now()-interval '2 minutes' WHERE token_hash=$1", [hash(first.refresh_token)]);
 assert.equal((await refresh(first.refresh_token)).data.error, 'invalid_grant');
 assert.equal((await mcp(second.access_token)).status, 401);
 assert.equal((await refresh(second.refresh_token)).data.error, 'invalid_grant');
});

test('access ends on expiry, suspension, disconnection and revocation', async () => {
 const a = await connect();
 await pg.query("UPDATE mcp_oauth_tokens SET expires_at=now()-interval '1 second' WHERE kind='access'");
 assert.equal((await mcp(a.access_token)).status, 401);
 const b = (await refresh(a.refresh_token)).data;
 await pg.query("UPDATE users SET status='SUSPENDED' WHERE id='amy'");
 assert.equal((await mcp(b.access_token)).status, 401);
 assert.equal((await refresh(b.refresh_token)).data.error, 'invalid_grant');
 await pg.query("UPDATE users SET status='ACTIVE' WHERE id='amy'");
 const [{ id }] = (await pg.query('SELECT id FROM mcp_tokens')).rows;
 assert.equal((await http(`/api/me/mcp-tokens/${id}`, { method: 'DELETE', raw: '{}', headers: { origin, cookie: 'session=amy' } })).status, 200);
 assert.equal((await mcp(b.access_token)).status, 401);
 assert.equal((await refresh(b.refresh_token)).data.error, 'invalid_grant');
 const c = await connect();
 assert.equal((await form('/oauth/revoke', { token: c.refresh_token })).status, 200);
 assert.equal((await mcp(c.access_token)).status, 401);
 assert.equal((await form('/oauth/revoke', { token: 'unknown' })).status, 200);
});

test('the connection limit is explained on the consent page', async () => {
 for (let i = 0; i < 10; i++) await connect('read');
 const refused = await decide(query());
 assert.deepEqual([refused.status, refused.data.error], [400, 'limit']);
});

test('older apps can register themselves', async () => {
 const register = data => http('/oauth/register', { method: 'POST', raw: JSON.stringify(data) });
 const made = await register({ client_name: 'Old\u202e app', redirect_uris: ['http://127.0.0.1:1234/cb'], token_endpoint_auth_method: 'client_secret_post' });
 assert.equal(made.status, 201);
 assert.deepEqual([made.data.client_name, made.data.token_endpoint_auth_method, made.data.client_secret], ['Old app', 'none', undefined]);
 const search = query({ client_id: made.data.client_id, redirect_uri: 'http://127.0.0.1:9999/cb' });
 assert.match((await view(search)).text, /An app running on this computer/);
 const code = codeOf(await decide(search));
 assert.equal((await exchange(code, { client_id: made.data.client_id, redirect_uri: 'http://127.0.0.1:9999/cb' })).status, 200);
 for (const redirect_uris of [undefined, [], ['http://evil.example/cb'], ['javascript:alert(1)'], ['https://a.example/#x'], ['https://u:p@a.example/']]) assert.equal((await register({ redirect_uris })).status, 400);
 assert.equal((await http('/oauth/register', { method: 'POST', raw: 'null' })).status, 400);
});

test('token endpoint errors follow the standard', async () => {
 assert.equal((await form('/oauth/token', { grant_type: 'password' })).data.error, 'unsupported_grant_type');
 assert.equal((await form('/oauth/token', { grant_type: '__proto__' })).data.error, 'unsupported_grant_type');
 assert.equal((await exchange('x', { resource: 'https://other.example' })).data.error, 'invalid_target');
 assert.equal((await http('/oauth/token')).status, 405);
 assert.equal((await http('/oauth/token', { method: 'POST', raw: 'a'.repeat(20_000) })).status, 413);
});

test('redirect addresses and metadata URLs are strict', () => {
 assert.ok(isValidRedirectUri('http://[::1]:80/cb') && !isValidRedirectUri('http://localhost.evil.example/cb'));
 assert.ok(matchesRedirectUri(['http://localhost/callback'], 'http://localhost:5123/callback'));
 for (const bad of ['http://127.0.0.1:5123/callback', 'http://localhost:5123/other', 'https://localhost:5123/callback', 'http://localhost:5123/callback?x=1']) assert.ok(!matchesRedirectUri(['http://localhost/callback'], bad), bad);
 assert.ok(!matchesRedirectUri(['https://a.example/cb'], 'https://a.example:444/cb'));
 assert.ok(isMetadataUrl('https://claude.ai/oauth/client'));
 for (const bad of ['http://a.example/x', 'https://a.example/', 'https://a.example:8443/x', 'https://127.0.0.1/x', 'https://2130706433/x', 'https://[::1]/x', 'https://u@a.example/x', 'https://a.example/x#y', 'https://a.example/b/../x']) assert.ok(!isMetadataUrl(bad), bad);
 for (const bad of ['127.0.0.1', '10.1.2.3', '100.64.0.1', '169.254.169.254', '172.20.0.1', '192.168.0.4', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'x']) assert.ok(!isPublicAddress(bad), bad);
 for (const good of ['1.1.1.1', '160.79.104.10', '2606:4700::1111']) assert.ok(isPublicAddress(good), good);
});

test('the page has the same copy in every language and keeps the request through sign-in', () => {
 const keys = o => Object.keys(o).sort();
 for (const language of ['en', 'ja']) { assert.deepEqual(keys(consentCopy[language]), keys(consentCopy.ko)); assert.deepEqual(keys(consentCopy[language].errors), keys(consentCopy.ko.errors)); }
 const next = `/oauth/authorize${query()}`;
 const page = renderConsentPage({ language: 'ko', view: 'login', providers: { google: true, kakao: true }, next });
 const href = /href="(\/auth\/google[^"]+)"/.exec(page)[1].replaceAll('&amp;', '&');
 assert.equal(new URL(href, origin).searchParams.get('next'), next);
});
