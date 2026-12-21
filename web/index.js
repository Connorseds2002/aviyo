// The website: every page (pages/), the shared page layout (views.js) and the files browsers load (assets/).
// The JSON the pages' scripts and the ACARS app talk to is in api/; code both use is in core/.
import { readFileSync } from 'node:fs';
import { ART } from '../core/brand.js';
import publicSite from './pages/public/site.js';
import publicResources from './pages/public/resources.js';
import publicAuth from './pages/public/auth.js';
import loginSteps from './pages/public/verify.js';
import legal from './pages/public/legal.js';
import memberPages from './pages/members/dashboard.js';
import booking from './pages/members/booking.js';
import profile from './pages/members/profile.js';
import passkeys from './pages/members/passkeys.js';
import acarsConnect from './pages/members/acars-connect.js';
import adminOverview from './pages/admin/overview.js';
import adminTables from './pages/admin/tables.js';
import adminPartners from './pages/admin/partners.js';
import adminPilots from './pages/admin/pilots.js';
import adminReview from './pages/admin/review.js';
import adminMessages from './pages/admin/messages.js';
import adminTransfers from './pages/admin/transfers.js';
import adminStaff from './pages/admin/staff.js';

// 'METHOD /path' -> (req, res, user, fields). A handler returns a page, or writes the response itself.
export const pages = { ...publicSite, ...publicResources, ...publicAuth, ...loginSteps, ...legal, ...memberPages, ...booking, ...profile, ...passkeys, ...acarsConnect,
  ...adminOverview, ...adminTables, ...adminPartners, ...adminMessages, ...adminPilots, ...adminReview, ...adminTransfers, ...adminStaff };

// Pages visitors can open without logging in. Anything else sends them to /login.
export const PUBLIC = ['/', '/map', '/routes', '/tours', '/events', '/notams', '/resources', '/airport', '/aircraft', '/login', '/register', '/acars', '/privacy', '/terms', '/partners', '/partners/image',
  '/auth/discord', '/auth/discord/callback', '/auth/google', '/auth/google/callback', '/register/oauth',
  '/verify', '/verify/resend', '/verify/email', '/2fa/setup', '/logout', '/forgot', '/reset']; // login steps: these check the half-done login themselves

const file = (path, type) => path && { type, body: readFileSync(new URL(path, import.meta.url)) }; // null: no such picture (404)
export const STATIC = {
  '/style.css': file('./assets/style.css', 'text/css'),
  '/site.js': file('./assets/site.js', 'text/javascript'), // every page: confirm prompts, back links, 2FA QR code
  '/map.js': file('./assets/map.js', 'text/javascript'),
  '/world.svg': file('./assets/world.svg', 'image/svg+xml'), // land outline for Profile > Destination map (Natural Earth, public domain)
  '/passkey.js': file('./assets/passkey.js', 'text/javascript'),
  '/book.js': file('./assets/book.js', 'text/javascript'), // also loaded by the ACARS app
  '/qrcode.js': file('./assets/qrcode.js', 'text/javascript'),
  '/logo.png': file(ART.banner, 'image/png'), // the banner logo, for the emails' header (core/emails.js)
  '/og.png': file(ART.share, 'image/png'), // 1200×630: the preview picture when a link to the site is shared (views.js)
  '/acars-logo.png': file(ART.square, 'image/png'), // square: the ACARS app's Discord status picture
};
