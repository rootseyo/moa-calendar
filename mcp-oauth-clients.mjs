import { lookup } from 'node:dns';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { randomUUID } from 'node:crypto';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_DOCUMENT = 16_384;
const CACHE_MS = 10 * 60_000;
const UNAPPROVED_CLIENT_LIMIT = 5000;

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(net, bits, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
// Ranges inside 2000::/3 that embed an IPv4 address or are not real destinations.
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) blocked.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address) {
 const family = isIP(address);
 if (family === 4) return !blocked.check(address, 'ipv4');
 return family === 6 && globalV6.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

const parseUrl = value => { try { return new URL(value); } catch { return null; } };
export const isLoopback = value => LOOPBACK.has(parseUrl(value)?.hostname);

export function isValidRedirectUri(value) {
 if (typeof value !== 'string' || value.length > 2000 || value.includes('#')) return false;
 const url = parseUrl(value);
 return Boolean(url) && !url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname)));
}

// Exact match, except that an app on this computer may listen on any port (RFC 8252 section 7.3).
export function matchesRedirectUri(registered, requested) {
 if (!isValidRedirectUri(requested)) return false;
 const withoutPort = value => { const url = new URL(value); url.port = ''; return url.href; };
 return registered.some(uri => uri === requested || (uri.startsWith('http:') && requested.startsWith('http:') && isLoopback(uri) && withoutPort(uri) === withoutPort(requested)));
}

const cleanName = value => (typeof value === 'string' ? value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim() : '').slice(0, 50).trim();

function readMetadata(document) {
 const uris = document?.redirect_uris;
 if (!Array.isArray(uris) || !uris.length || uris.length > 20 || !uris.every(isValidRedirectUri)) return null;
 return { name: cleanName(document.client_name) || new URL(uris[0]).hostname, redirectUris: uris };
}

export function isMetadataUrl(value) {
 const url = typeof value === 'string' && value.length <= 500 ? parseUrl(value) : null;
 return Boolean(url) && url.href === value && url.protocol === 'https:' && !url.port && !url.username && !url.password && !value.includes('#') && url.pathname !== '/' && !isIP(url.hostname.replace(/^\[|\]$/g, ''));
}

// Only public addresses, and the connection uses the very address that was checked.
function publicLookup(hostname, options, callback) {
 lookup(hostname, { ...options, all: true }, (error, addresses) => {
  if (error) return callback(error);
  if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) return callback(new Error('Address not allowed'));
  if (options.all) callback(null, addresses); else callback(null, addresses[0].address, addresses[0].family);
 });
}

function fetchDocument(url) {
 return new Promise((resolve, reject) => {
  const req = https.get(url, { lookup: publicLookup, agent: false, signal: AbortSignal.timeout(5000), headers: { Accept: 'application/json', 'User-Agent': 'mcp-oauth-client-metadata' } }, res => {
   // Redirects are not followed.
   if (res.statusCode !== 200) { res.destroy(); return reject(new Error(`Status ${res.statusCode}`)); }
   const chunks = [];
   let size = 0;
   res.on('data', chunk => { size += chunk.length; if (size > MAX_DOCUMENT) res.destroy(new Error('Document too large')); else chunks.push(chunk); });
   res.on('error', reject);
   res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (error) { reject(error); } });
  });
  req.on('error', reject);
 });
}

const cache = new Map();
export async function loadClient({ one }, id, { fetchMetadata = fetchDocument, now = Date.now() } = {}) {
 if (typeof id !== 'string') return null;
 if (!isMetadataUrl(id)) {
  const row = await one('SELECT id, name, redirect_uris FROM mcp_oauth_clients WHERE id = $1', id);
  return row ? { id, name: row.name, redirectUris: row.redirect_uris } : null;
 }
 const saved = cache.get(id);
 if (saved && now - saved.at < CACHE_MS) return saved.client;
 let client = null;
 try {
  const document = await fetchMetadata(id);
  const metadata = document?.client_id === id ? readMetadata(document) : null;
  if (metadata) client = { id, ...metadata, verifiedHost: new URL(id).hostname };
 } catch (error) { console.warn('MCP_CLIENT_METADATA:', new URL(id).hostname, error.message); }
 if (cache.size >= 500) cache.clear();
 // A failure is remembered only briefly, so a temporary outage does not block the next attempt.
 cache.set(id, { client, at: client ? now : now - CACHE_MS + 15_000 });
 return client;
}

export async function registerClient({ one, run }, document) {
 const metadata = readMetadata(document);
 if (!metadata) return null;
 await run("DELETE FROM mcp_oauth_clients WHERE approved_at IS NULL AND created_at < now() - interval '7 days'");
 const { count } = await one('SELECT count(*)::int AS count FROM mcp_oauth_clients WHERE approved_at IS NULL');
 if (count >= UNAPPROVED_CLIENT_LIMIT) throw Object.assign(new Error('Too many registrations'), { status: 503 });
 const id = `moa_client_${randomUUID()}`;
 await run('INSERT INTO mcp_oauth_clients(id, name, redirect_uris) VALUES($1, $2, $3)', id, metadata.name, JSON.stringify(metadata.redirectUris));
 return { id, ...metadata };
}
