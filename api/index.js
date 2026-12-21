// The API: JSON for the vQFA ACARS app, the Discord bot, the GitHub build (new ACARS releases), the website's own scripts
// (booking globe, passkeys, live map) and anyone reading the public lists; plus the ACARS installer download.
// Everything here is under /api/ or /download/, which is all that answers on API_URL. Code shared with the website is in core/.
import publicApi from './public.js';
import downloads from './downloads.js';
import botApi, { checkBotKey } from './bot.js';
import releaseApi, { checkReleaseKey } from './release.js';
import acarsApi, { checkAppVersion } from './acars.js';
import booking from './booking.js';
import connect from './connect.js';
import passkeys from './passkeys.js';

export { checkBotKey, checkReleaseKey, checkAppVersion };

// 'METHOD /path' -> (req, res, user, fields), like the website's pages.
export const routes = { ...publicApi, ...downloads, ...botApi, ...releaseApi, ...acarsApi, ...booking, ...connect, ...passkeys };

// When the website and the API run apart (SERVE=web / SERVE=api, see server.js):
// BROWSER: called by the website's own pages with the pilot's login cookie (passkeys, the booking globe), so they stay with the website.
export const BROWSER = new Set([...Object.keys(passkeys), ...Object.keys(booking).filter((k) => !k.includes(' /api/acars/'))]);
// BOTH: public lists, the app's version check and the installer. The website keeps these, so apps built before the API had
// its own address still find and download the new version (and the live map and download button keep working).
export const BOTH = new Set([...Object.keys(publicApi), ...Object.keys(downloads)]);

// Answered without a pilot login. /api/bot/ and /api/release/ check their own keys; /api/acars/ needs the app's key.
export const PUBLIC = ['/api/routes', '/api/airports', '/api/fleet', '/api/events', '/api/tours', '/api/live', '/api/acars-version',
  '/download/aviyo-acars-setup.exe', '/download/aviyo-acars.zip',
  '/api/connect/start', '/api/connect/poll', '/api/passkey/login-options', '/api/passkey/login']; // login steps: these check the half-done login themselves
