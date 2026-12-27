import { translateSource } from './public/translations.js';
import { readFileSync, statSync } from 'node:fs';

const assets = new Map([
 ['/theme.js', 'text/javascript; charset=utf-8'],
 ['/locale.js', 'text/javascript; charset=utf-8'],
 ['/analytics.js', 'text/javascript; charset=utf-8'],
 ['/translations.js', 'text/javascript; charset=utf-8'],
 ['/app.js', 'text/javascript; charset=utf-8'],
 ['/sandbox.js', 'text/javascript; charset=utf-8'],
 ['/quick-add.js', 'text/javascript; charset=utf-8'],
 ['/japanese.js', 'text/javascript; charset=utf-8'],
 ['/wiki.js', 'text/javascript; charset=utf-8'],
 ['/board-and-inbox.js', 'text/javascript; charset=utf-8'],
 ['/login-devices.js', 'text/javascript; charset=utf-8'],
 ['/month-scroll.js', 'text/javascript; charset=utf-8'],
 ['/ai-connections.js', 'text/javascript; charset=utf-8'],
 ['/event-money.js', 'text/javascript; charset=utf-8'],
 ['/usage-clicks.js', 'text/javascript; charset=utf-8'],
 ['/oauth-consent.js', 'text/javascript; charset=utf-8'],
 ['/assignee-lanes.js', 'text/javascript; charset=utf-8'],
 ['/customer-share.js', 'text/javascript; charset=utf-8'],
 ['/assignee-lanes.css', 'text/css; charset=utf-8'],
 ['/event-utils.js', 'text/javascript; charset=utf-8'],
 ['/timezone.js', 'text/javascript; charset=utf-8'],
 ['/lunar.js', 'text/javascript; charset=utf-8'],
 ['/weather.js', 'text/javascript; charset=utf-8'],
 ['/vendor/korean-lunar-calendar.mjs', 'text/javascript; charset=utf-8'],
 ['/vendor/korean-lunar-calendar.LICENSE.txt', 'text/plain; charset=utf-8'],
 ['/holidays.js', 'text/javascript; charset=utf-8'],
 ['/legal.css', 'text/css; charset=utf-8'],
 ['/style.css', 'text/css; charset=utf-8'],
 ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
 ['/sw.js', 'text/javascript; charset=utf-8'],
 ['/privacy.html', 'text/html; charset=utf-8'],
 ['/terms.html', 'text/html; charset=utf-8'],
 ['/favicon.svg', 'image/svg+xml'],
 ['/favicon.ico', 'image/x-icon'],
 ['/og-image.png', 'image/png'],
 ...['favicon-32.png', 'favicon-48.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'].map(name => [`/icons/${name}`, 'image/png']),
]);
const escapeHTML = value => value.replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
// The home page content changes when index.html or the landing script changes; tell crawlers when that was.
const siteLastModified = () => new Date(Math.max(...['/index.html', '/app.js'].map(path => statSync(new URL(`./public${path}`, import.meta.url)).mtimeMs))).toISOString().slice(0, 10);
const publicFile = path => readFileSync(new URL(`./public${path}`, import.meta.url));

// Public resources do not depend on a login session or database connection.
export function servePublicPage(req, res, pathname, appOrigin, metaOverride = null) {
 if (!['GET', 'HEAD'].includes(req.method)) return false;
 const origin = new URL(appOrigin).origin;
 const send = (type, content, cache = 'no-store', status = 200) => {
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', cache);
  res.statusCode = status;
  res.end(req.method === 'HEAD' ? undefined : content);
  return true;
 };
 if(pathname==='/app.en.js')return send('text/javascript; charset=utf-8',translateSource(publicFile('/app.js').toString('utf8')),'public, max-age=3600');
 const localizedModule=pathname.match(/^\/(app|board-and-inbox|sandbox|weather)\.ja\.js$/);
 if(localizedModule){
  let source=translateSource(publicFile('/'+localizedModule[1]+'.js').toString('utf8'),'ja');
  if(localizedModule[1]==='app')source=source.replace(/(from '\.\/(?:board-and-inbox|sandbox|weather))\.js/g,'$1.ja.js');
  return send('text/javascript; charset=utf-8',source,'public, max-age=3600');
 }
 if(/^\/(en|ko|ja)$/.test(pathname)){res.setHeader('Location',pathname+'/');return send('text/plain; charset=utf-8','Redirecting','no-store',301);}
 if (pathname === '/privacy' || pathname === '/privacy/') { res.setHeader('Location', '/privacy.html?v=20261013-oauth-v2'); return send('text/plain; charset=utf-8', 'Redirecting', 'no-store', 301); }
 if (pathname === '/terms' || pathname === '/terms/') { res.setHeader('Location', '/terms.html?v=20261013-oauth-v2'); return send('text/plain; charset=utf-8', 'Redirecting', 'no-store', 301); }
 if (assets.has(pathname)) return send(assets.get(pathname), publicFile(pathname), ['/privacy.html','/terms.html','/sw.js'].includes(pathname)?'no-store':'public, max-age=3600');
 if (pathname === '/robots.txt') {
  return send('text/plain; charset=utf-8', `User-agent: *\nAllow: /$\nAllow: /en/$\nAllow: /ja/$\nAllow: /app.ja.js\nAllow: /japanese.js\nAllow: /wiki.js\nAllow: /board-and-inbox.ja.js\nAllow: /sandbox.ja.js\nAllow: /weather.ja.js\nAllow: /ko/$\nAllow: /privacy.html$\nAllow: /terms.html$\nAllow: /theme.js\nAllow: /locale.js\nAllow: /translations.js\nAllow: /app.en.js\nAllow: /app.js\nAllow: /sandbox.js\nAllow: /quick-add.js\nAllow: /board-and-inbox.js\nAllow: /sw.js\nAllow: /event-utils.js\nAllow: /timezone.js\nAllow: /holidays.js\nAllow: /lunar.js\nAllow: /weather.js\nAllow: /style.css\nAllow: /icons/\nAllow: /favicon\nAllow: /og-image.png\nAllow: /manifest.webmanifest\nDisallow: /\n\nSitemap: ${origin}/sitemap.xml\n`, 'public, max-age=3600');
 }
 if (pathname === '/sitemap.xml') {
  const languageLinks=`<xhtml:link rel="alternate" hreflang="ja" href="${escapeHTML(origin)}/ja/"/><xhtml:link rel="alternate" hreflang="ko" href="${escapeHTML(origin)}/ko/"/><xhtml:link rel="alternate" hreflang="en" href="${escapeHTML(origin)}/en/"/><xhtml:link rel="alternate" hreflang="x-default" href="${escapeHTML(origin)}/"/>`;
  const lastmod=siteLastModified();
  return send('application/xml; charset=utf-8', `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${['/','/ko/','/en/','/ja/'].map(path=>`<url><loc>${escapeHTML(origin+path)}</loc><lastmod>${lastmod}</lastmod>${languageLinks}</url>`).join('')}</urlset>`, 'public, max-age=3600');
 }
 if (pathname.startsWith('/api/') || pathname.startsWith('/auth/')) return false;
 const routeLocale=pathname.match(/^\/(en|ko|ja)\/$/)?.[1];
 const language=routeLocale || req.headers?.cookie?.match(/(?:^|;\s*)moa_language=(en|ja|ko)(?:;|$)/)?.[1] || 'en';
 const isHome=pathname==='/'||Boolean(routeLocale);
 const isAppRoute = isHome || /^\/settings(?:\/(?:calendars(?:\/[a-zA-Z0-9_-]{2,50})?|ai|icloud|google|migrate|account|preferences|sessions|shares|workspaces))?\/?$/.test(pathname) || /^\/[a-zA-Z0-9_-]{2,50}\/?$/.test(pathname) || /^\/invite\/(?:workspace\/)?[a-zA-Z0-9_-]+\/?$/.test(pathname);
 if (!isAppRoute) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  return send('text/plain; charset=utf-8', '페이지를 찾을 수 없습니다.', 'no-store', 404);
 }
 const robots = isHome ? 'index, follow, max-image-preview:large' : 'noindex, nofollow';
 res.setHeader('X-Robots-Tag', robots);
 let template=publicFile('/index.html').toString('utf8');
 if(routeLocale)template=template.replaceAll('"url":"__SITE_URL__/"',`"url":"__SITE_URL__/${routeLocale}/"`).replaceAll('__SITE_URL__/#website',`__SITE_URL__/${routeLocale}/#website`);
 if(language!=='ko'){
  template=translateSource(template,language).replace('<html lang="ko">',`<html lang="${language}">`).replace('content="ko_KR"',`content="${language==='ja'?'ja_JP':'en_US'}"`).replaceAll('"inLanguage":"ko"',`"inLanguage":"${language}"`);
  template=template.replace(/(name="(?:application-name|apple-mobile-web-app-title)" content=")[^"]+"/g,'$1모아 캘린더"');
 }
 if (metaOverride) {
  if (metaOverride.title) {
   const safeTitle = escapeHTML(metaOverride.title);
   template = template
    .replace(/<title>[^<]*<\/title>/, `<title>${safeTitle}</title>`)
    .replace(/(<meta property="og:title" content=")[^"]*(">)/, `$1${safeTitle}$2`)
    .replace(/(<meta name="twitter:title" content=")[^"]*(">)/, `$1${safeTitle}$2`);
  }
  if (metaOverride.description) {
   const safeDesc = escapeHTML(metaOverride.description);
   template = template
    .replace(/(<meta name="description" content=")[^"]*(">)/, `$1${safeDesc}$2`)
    .replace(/(<meta property="og:description" content=")[^"]*(">)/, `$1${safeDesc}$2`)
    .replace(/(<meta name="twitter:description" content=")[^"]*(">)/, `$1${safeDesc}$2`);
  }
 }
 // No session cookie → definitely a guest: skip painting the calendar skeleton (prevents a calendar flash before the login page).
 // The cookie is HttpOnly, so only the server can make this call before first paint.
 const hasSession = /(?:^|;\s*)session=[^;\s]/.test(req.headers?.cookie || '');
 if (!hasSession) template = template.replace(/<html lang="(\w+)">/, '<html lang="$1" data-boot="guest">');
 res.setHeader('Vary', 'Cookie');
 const pageUrl = metaOverride?.pageUrl || (origin + (isHome ? pathname : '/'));
 const html = template
  .replaceAll('__PAGE_URL__', escapeHTML(pageUrl))
  .replaceAll('__SITE_URL__', escapeHTML(origin))
  .replaceAll('__ROBOTS__', robots);
 return send('text/html; charset=utf-8', html);
}
