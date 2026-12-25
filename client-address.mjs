import { isIP } from 'node:net';

// Groups requests by where they come from. The server listens on loopback only, behind Cloudflare, which sets
// cf-connecting-ip itself; the first x-forwarded-for entry can be chosen by the client, so it is not used.
export function clientAddress(req) {
 return addressKey(String(req.headers['cf-connecting-ip'] || req.headers['x-real-ip'] || req.socket?.remoteAddress || '').trim());
}

// One household or server usually holds a whole IPv6 /64, so its addresses count as one.
export function addressKey(address) {
 const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
 if (mapped) return mapped;
 if (isIP(address) !== 6) return isIP(address) ? address : 'unknown';
 const [head, tail] = new URL(`http://[${address.split('%')[0]}]`).hostname.slice(1, -1).split('::');
 const start = head ? head.split(':') : [], end = tail ? tail.split(':') : [];
 const groups = tail === undefined ? start : [...start, ...Array(8 - start.length - end.length).fill('0'), ...end];
 return `${groups.slice(0, 4).join(':')}::/64`;
}
