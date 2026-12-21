// Every setting comes from environment variables. See .env.example for what each one does.
import { IS_VQFA, VA_NAME } from './brand.js';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const env = process.env;

export const PORT = Number(env.PORT) || 3000;
export const BASE_URL = (env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
// Optional second address for the ACARS app's API, e.g. https://api.vqfa.co.uk, pointing at this same server. On that address only
// /api/... and the installer download answer; any website page is sent to BASE_URL, so logins and cookies stay on one address.
// Unset = the API answers on BASE_URL only (it always does there too, for apps built before the API address existed).
export const API_URL = /^https?:\/\/[^\s/]+$/.test((env.API_URL || '').trim().replace(/\/+$/, '')) ? env.API_URL.trim().replace(/\/+$/, '') : '';
if (env.API_URL && !API_URL) console.warn('API_URL must be an address like https://api.vqfa.co.uk (no path), so the API address is off.');
export const API_HOST = API_URL ? new URL(API_URL).host.toLowerCase() : '';
// Which part this process runs: 'web' (the website), 'api' (the API) or, by default, both. Two processes, one with SERVE=web
// and one with SERVE=api, share one database and run the site and the API apart (docker-compose.yml does this).
const serve = String(env.SERVE || '').trim().toLowerCase();
export const SERVE = serve === 'web' || serve === 'api' ? serve : 'all';
if (serve && serve !== SERVE) console.warn(`SERVE must be web or api (or empty for both), not "${env.SERVE}", so this process runs both.`);
if (SERVE === 'api' && !API_URL) console.warn('SERVE=api without API_URL: set API_URL to this API\'s address.');
// The database: MySQL, a server of its own (the "db" container in the stack). Daily backups go in BACKUP_DIR (last 14 kept).
export const DB = {
  host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT) || 3306, name: env.DB_NAME || 'vqfa',
  user: env.DB_USER || 'vqfa', password: env.DB_PASSWORD || '',
  tls: env.DB_TLS !== 'off',                // encrypted connection; the server's certificate is accepted unless DB_TLS_VERIFY=on
  verifyTls: env.DB_TLS_VERIFY === 'on',
};
export const BACKUP_DIR = env.BACKUP_DIR || 'backups';
export const PREFIX = (env.CALLSIGN_PREFIX || 'QFA').toUpperCase();
export const ACARS_URL = env.ACARS_URL || '/acars';
export const DEFAULT_HUBS = (env.HUBS || 'YSSY,YMML,YBBN,YPPH').split(',');
// The oldest ACARS app allowed to start flights. Older apps (and ones from before 1.1.0, which don't say their version) can still
// finish and file a flight already in the air, but are asked to update before anything else. Unset = every version works.
export const ACARS_MIN_VERSION = /^\d{1,5}(\.\d{1,5}){0,3}[A-Za-z]?$/.test(env.ACARS_MIN_VERSION || '') ? env.ACARS_MIN_VERSION : '';
if (env.ACARS_MIN_VERSION && !ACARS_MIN_VERSION) console.warn('ACARS_MIN_VERSION is not a version number like 1.1.0, so every app version is allowed.');
// The installer pilots download, with version.txt beside it: acars/dist (where `npm run build` in acars/ puts it), or ACARS_DIR,
// e.g. a folder on the host's persistent volume so a release uploaded by the GitHub build (ACARS_RELEASE_KEY) survives a redeploy.
export const ACARS_SETUP = env.ACARS_DIR ? pathToFileURL(join(resolve(env.ACARS_DIR), 'aviyo-acars-setup.exe'))
  : new URL('../acars/dist/aviyo-acars-setup.exe', import.meta.url);

// Shared secret the GitHub "ACARS build" workflow uses to publish a new app version here (POST /api/release/acars).
// Unset = that endpoint is off (404). Short keys are refused: whoever has it chooses the program every pilot installs.
export const ACARS_RELEASE_KEY = (env.ACARS_RELEASE_KEY || '').length >= 32 ? env.ACARS_RELEASE_KEY : '';
if (env.ACARS_RELEASE_KEY && !ACARS_RELEASE_KEY) console.warn('ACARS_RELEASE_KEY is shorter than 32 characters, so publishing ACARS releases from GitHub is off.');
// Admin > Overview > "Update from GitHub": the newest release of this repository (its installer and version.txt, made by the ACARS build).
// ACARS_GITHUB_REPO only needs setting for a fork. ACARS_GITHUB_TOKEN only for a private repository (read access to its releases).
// Another airline (VA_NAME) has no default: vQFA's app would connect its pilots to vQFA.
export const ACARS_GITHUB_REPO = env.ACARS_GITHUB_REPO || (IS_VQFA ? 'vqfa/acars' : '');
export const ACARS_GITHUB_TOKEN = env.ACARS_GITHUB_TOKEN || '';

// Shown in the privacy policy and terms: who to contact about personal data, and whose law applies.
export const CONTACT_EMAIL = env.CONTACT_EMAIL || '';
export const SUPPORT_URL = env.SUPPORT_URL || (IS_VQFA ? 'https://vqfa.co.uk/tickets' : env.DISCORD_INVITE || BASE_URL); // the VA's support tickets: where pilots appeal a rejected flight
export const LEGAL_COUNTRY = env.LEGAL_COUNTRY || 'Australia';

// Staff permissions. Full admins have all of them.
export const PERMS = ['pireps', 'routes', 'fleet', 'airports', 'tours', 'events', 'partners', 'users'];

export const DISCORD = {
  clientId: env.DISCORD_CLIENT_ID,
  clientSecret: env.DISCORD_CLIENT_SECRET,
  guildId: env.DISCORD_GUILD_ID,
  invite: env.DISCORD_INVITE,
  botToken: env.DISCORD_BOT_TOKEN,
  membersWebhook: env.DISCORD_MEMBERS_WEBHOOK, // members' announcements channel: new ACARS versions (Admin > Overview)
  staffWebhook: env.DISCORD_STAFF_WEBHOOK, // staff channel: flights waiting for review or auto-rejected (pireps.js)
  flightsWebhook: env.DISCORD_FLIGHTS_WEBHOOK, // members' channel: a post each time a pilot lands with ACARS (pireps.js)
  pilotRoleId: env.DISCORD_PILOT_ROLE_ID, // given to pilots who link Discord (needs the bot token and guild id)
};

// Shared secret for the vQFA Discord bot's pilot lookup (/api/bot/pilots). Unset = that endpoint is off (404).
// Short keys are refused so a guessable one can't be used by mistake.
export const BOT_API_KEY = (env.BOT_API_KEY || '').length >= 32 ? env.BOT_API_KEY : '';
if (env.BOT_API_KEY && !BOT_API_KEY) console.warn('BOT_API_KEY is shorter than 32 characters, so the bot pilot lookup is off.');

// "Log in with Google". Off unless both are set.
export const GOOGLE = { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };

// Email (verification codes). Unset = codes are printed to the server log (local testing only).
export const SENDMAIL = env.SENDMAIL || '';
export const MAIL_FROM = env.MAIL_FROM || `${VA_NAME} <noreply@${new URL(BASE_URL).hostname}>`;

// Captcha on the Join form. Off (null) unless both keys are set, so local dev and tests need nothing.
export const TURNSTILE = env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY
  ? { siteKey: env.TURNSTILE_SITE_KEY, secretKey: env.TURNSTILE_SECRET_KEY }
  : null;

// "111=pireps,events;222=*"  ->  { '111': ['pireps', 'events'], '222': ['*'] }
