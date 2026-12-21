// The vQFA ACARS app's "Log in": it gets a code to show the pilot, then asks until the pilot has typed it on the website.
// How it works: core/app-connect.js. The page the pilot types the code on: web/pages/members/acars-connect.js.
import { json } from '../core/lib.js';
import { clientIp } from '../core/auth.js';
import { startConnect, pollConnect } from '../core/app-connect.js';

export default {
  // Called by the app. No login yet: the app has only the crew centre address. The host's proxy adds the real IP last.
  'POST /api/connect/start': async (req, res) => json(res, await startConnect(clientIp(req))),
  // Called by the app every few seconds with its secret token.
  'POST /api/connect/poll': async (req, res, user, f) => json(res, await pollConnect(f.token)),
};
