// vQFA Crew Centre server: one process serves both the website and the API. Start with `npm start`; settings are in .env (see .env.example).
//
// Where things are:
//   web/      the website: pages (public, members, admin), page layout (views.js), CSS, browser scripts and images (assets/)
//   api/      JSON for the ACARS app, the Discord bot, the GitHub release upload, the website's own scripts; the installer download
//   core/     code both use: settings (config.js), database (db.js), logins and keys (auth.js), flight reports (pireps.js),
//             outside services (external.js), emails, Discord messages, the error log, backups
//   acars/    the vQFA ACARS desktop app (separate package)
import { VA_NAME } from './core/brand.js';
import http from 'node:http';
import { PORT, BASE_URL, API_URL, API_HOST, CONTACT_EMAIL, SERVE } from './core/config.js';
import { HttpError, Raw, html, send, json, redirect, readBody } from './core/lib.js';
import { webLogin, apiUser, permsOf, expireLoginFailures, secureCookie } from './core/auth.js';
import { startBackups } from './core/backup.js';
import { cleanupOldTracks } from './core/pireps.js';
import { logError, errorMessage } from './core/errors.js';
import { remindInactive } from './core/notify.js';
import { isExec } from './core/staff.js';
import * as web from './web/index.js';
import * as api from './api/index.js';
import { layout } from './web/views.js';

// Every page and API call: 'METHOD /path' -> (req, res, user, fields). A handler returns a page, or writes the response itself.
for (const key of Object.keys(web.pages)) if (key in api.routes) throw new Error(`${key} is both a website page and an API route`);
// SERVE (core/config.js): this process runs the website, the API, or both. Apart, each answers only its own part and they share
// the database: the API gets everything under /api/ and /download/ except the routes the website's own pages call (api.BROWSER).
const only = (keep) => Object.fromEntries(Object.entries(api.routes).filter(([key]) => keep(key)));
const pages = SERVE === 'api' ? only((key) => !api.BROWSER.has(key))
  : SERVE === 'web' ? { ...web.pages, ...only((key) => api.BROWSER.has(key) || api.BOTH.has(key)) }
  : { ...web.pages, ...api.routes };

// Paths visitors can open without logging in. Anything not listed here sends them to /login.
const PUBLIC = new Set([...web.PUBLIC, ...api.PUBLIC]);
const { STATIC } = web;

// The site's address is https (BASE_URL): the browser is told to use only https, and cookies are sent only over https.
const HTTPS = BASE_URL.startsWith('https://');

// Content Security Policy: the browser runs scripts from this site only, plus the outside files the pages load on purpose,
// by their exact address so nothing else on those CDNs can run: Cloudflare Turnstile (Join form), Leaflet (/map), globe.gl (/book).
// There's no inline <script> or onclick="..." anywhere (tests/web.test.js checks every page), so injected HTML can't run code.
// Changing a CDN version in web/assets/map.js or web/assets/book.js? Change it here too (tests/web.test.js checks that as well).
const LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min';
const GLOBE = 'https://cdn.jsdelivr.net/npm/globe.gl@2.46.2/dist/globe.gl.min.js';
const EARTH = 'https://cdn.jsdelivr.net/npm/three-globe@2.45.6/example/img/earth-dark.jpg';
const TURNSTILE = 'https://challenges.cloudflare.com';
const CSP = [
  "default-src 'self'",
  `script-src 'self' ${TURNSTILE} ${LEAFLET}.js ${GLOBE}`,
  `style-src 'self' 'unsafe-inline' ${LEAFLET}.css`, // inline style="..." in a few pages; the globe adds a <style> element
  `img-src 'self' data: blob: https://tile.openstreetmap.org ${EARTH}`,
  `connect-src 'self' ${TURNSTILE} ${EARTH}`,
  `frame-src ${TURNSTILE}`,
  "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

async function handle(req, res) {
  if (!URL.canParse(req.url, 'http://localhost')) throw new HttpError(400); // e.g. GET //
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;

  // The ACARS app's API address (API_URL), if set: only the API and the installer answer there; website pages go to the site.
  // A process running only the API (SERVE=api) treats every request this way.
  const onApi = SERVE === 'api' || (API_HOST && String(req.headers.host || '').toLowerCase() === API_HOST);
  // Behind the host's proxy, a visitor who typed http:// is sent to the https address, same page.
  if (HTTPS && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'http') {
    res.writeHead(308, { location: (onApi ? API_URL || BASE_URL : BASE_URL) + path + url.search });
    return res.end();
  }
  if (onApi && !path.startsWith('/api/') && !path.startsWith('/download/')) {
    res.writeHead(308, { location: BASE_URL + path + url.search });
    return res.end();
  }

  const file = req.method === 'GET' && STATIC[path];
  if (file) return send(res, 200, file.body, file.type, { 'cache-control': 'max-age=300' });

  // CSRF, second line of defence after the SameSite=Strict session cookie: browsers say where a request comes from
  // (Sec-Fetch-Site), and a form another website submits to us is refused. That includes logging a visitor into someone
  // else's account, which the cookie can't stop. The ACARS app and other programs don't send the header, so they're unaffected.
  const from = req.headers['sec-fetch-site'];
  if (req.method !== 'GET' && req.method !== 'HEAD' && from && from !== 'same-origin' && from !== 'none') {
    throw new HttpError(403, 'Requests from other websites are not allowed.');
  }

  const page = pages[`${req.method} ${path}`];
  // The website running apart from the API (SERVE=web): the ACARS app shows this to a pilot whose app still uses this address.
  if (!page && `${req.method} ${path}` in api.routes) throw new HttpError(404, `The ${VA_NAME} API has moved to ${API_URL || 'its own address'}. Update ${VA_NAME} ACARS.`);
  if (!page) throw new HttpError(404);

  // The Discord bot's read-only pilot lookup: its own key, no pilot login.
  if (path.startsWith('/api/bot/')) {
    api.checkBotKey(req);
    res.setHeader('cache-control', 'no-store');
    return page(req, res, null, Object.fromEntries(url.searchParams));
  }

  // The GitHub build publishing a new ACARS version: its own key; the body is the installer, so it's not read as a form here.
  if (path.startsWith('/api/release/')) {
    api.checkReleaseKey(req);
    res.setHeader('cache-control', 'no-store');
    return page(req, res, null, Object.fromEntries(url.searchParams));
  }

  // The ACARS app logs in with an API key; browsers with the session cookie.
  const isAcars = path.startsWith('/api/acars/');
  const login = isAcars ? null : await webLogin(req);
  const user = isAcars ? await apiUser(req) : login && !login.step ? login.user : null;
  req.userId = (user ?? login?.user)?.id; // for the error log
  if (isAcars && !user) throw new HttpError(401, 'Missing or invalid API key');
  if (isAcars) api.checkAppVersion(req, path); // too old: update first (a flight already in the air can still be filed)
  // Pages for a logged-in pilot (their API key, email, flights) aren't kept in the browser's cache after they log out.
  if (user || login) res.setHeader('cache-control', 'no-store');
  // A half-done login (email not confirmed, 2FA code not entered yet) goes to its next step.
  if (!PUBLIC.has(path) && !user) {
    // Connecting the ACARS app: come back to that page after logging in (the dashboard sends them here; see dashboard.js).
    const back = path === '/acars/connect' ? { 'set-cookie': `next=acars; HttpOnly; SameSite=Lax; Path=/; Max-Age=900${secureCookie(req)}` } : {};
    return redirect(res, !login ? '/login' : login.step === '2fa-setup' ? '/2fa/setup' : '/verify', back);
  }
  if (path.startsWith('/admin') && !(await permsOf(user)).size && !await isExec(user)) throw new HttpError(403, 'Staff only');

  const fields = req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
  const result = await page(req, res, user, fields);
  if (result instanceof Raw) send(res, 200, result.text);
}

const TITLES = { 400: "That didn't work", 401: 'Please log in', 403: 'Not allowed', 404: 'Page not found', 413: 'Too large', 429: 'Too many tries', 500: 'Something went wrong' };

const server = http.createServer(async (req, res) => {
  // No framing by other sites (stops clickjacking on admin buttons); no content-type guessing; don't leak URLs to other sites.
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');
  res.setHeader('content-security-policy', CSP);
  res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'); // passkeys still work
  res.setHeader('cross-origin-opener-policy', 'same-origin'); // a page we open can't script us back (logins are redirects, not pop-ups)
  if (HTTPS) res.setHeader('strict-transport-security', 'max-age=31536000'); // browsers use https only, for a year
  try {
    await handle(req, res);
  } catch (e) {
    // Expected problems (bad input, no permission, not found) carry a status and a message written for the visitor.
    // Anything else is a bug or an outage: it gets an error code, saved to the error log (Admin > Errors).
    const status = typeof e.status === 'number' ? e.status : 500;
    const message = status === 500 ? errorMessage(await logError(e, `${req.method} ${req.url.split('?')[0]}`, req.userId)) : e.message;
    if (res.headersSent) return res.end();
    if (req.url.startsWith('/api/')) return json(res, { error: message }, status); // the ACARS app shows this message to the pilot
    send(res, status, (await layout(TITLES[status] || 'Error', null, html`<section class="card"><h1>${TITLES[status] || 'Error'}</h1><p>${message}</p>
<p><a href="/" data-back>Go back</a> · <a href="/">Home</a></p></section>`)).text);
  }
});
server.listen(PORT, () => console.log(`${VA_NAME} ${SERVE === 'all' ? '' : `(${SERVE} only) `}listening on http://localhost:${PORT}`));
// The privacy policy and terms only give a way to contact the operator when CONTACT_EMAIL is set (web/pages/public/legal.js).
if (!CONTACT_EMAIL) console.warn(`[${VA_NAME}] CONTACT_EMAIL is not set: the privacy policy, terms and footer have no email contact. Set it in .env.`);
// Backups and clean-ups run once per database: in the website's process when the website and API run apart.
if (SERVE !== 'api') startBackups();
// Kept only as long as the privacy page says: flight paths two days (even if a pilot abandons ACARS without filing),
// login-throttle rows (emails, ACARS login IPs) 15 minutes even when no later failure prunes them.
const expire = async () => {
  try { await cleanupOldTracks(); await expireLoginFailures(); } catch (e) { await logError(e, 'expire old flight paths and login throttle rows'); }
};
// Inactivity reminder emails (Admin > Settings, off until the CEO or DCEO turns them on): checked every hour, 50 pilots at a time.
const remind = async () => { try { await remindInactive(); } catch (e) { await logError(e, 'inactivity reminders'); } };
if (SERVE !== 'api') {
  await expire();
  setInterval(expire, 60e3).unref(); // every minute: two small DELETEs, and a 15-minute row is gone within 16
  setTimeout(remind, 60e3).unref();
  setInterval(remind, 3600e3).unref();
}
