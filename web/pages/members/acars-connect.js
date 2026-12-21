// The page vQFA ACARS opens when the pilot presses "Log in": they type the code the app shows (core/app-connect.js).
import { VA_NAME } from '../../../core/brand.js';
import { html } from '../../../core/lib.js';
import { reserveTry, loginSucceeded } from '../../../core/auth.js';
import { approveCode } from '../../../core/app-connect.js';
import { sendMail } from '../../../core/mail.js';
import { logError } from '../../../core/errors.js';
import { BASE_URL } from '../../../core/config.js';
import { layout } from '../../views.js';

const connectPage = async (user, error, done) => await layout(`Connect ${VA_NAME} ACARS`, user, html`<section class="card narrow">
<h1>Connect ${VA_NAME} ACARS</h1>
${done ? html`<p role="status"><b>Connected.</b> Go back to the ${VA_NAME} ACARS app: it's logged in as ${user.name}. You can close this page.</p>`
    : html`<p>Type the code the ${VA_NAME} ACARS app is showing on <b>your own computer</b>.</p>
<p class="muted">Never type a code someone sent you or asked you for: it would let their app file flights as you.</p>
${error ? html`<p class="error" role="alert">${error}</p>` : ''}
<form method="post" action="/acars/connect" class="stack">
<label>Code <input name="code" class="code" required autocomplete="off" autocapitalize="characters" maxlength="9" placeholder="ABCD-1234" autofocus></label>
<button>Connect</button></form>`}</section>`);

export default {
  // For a logged-in pilot (anyone else is sent to log in first, then back here).
  'GET /acars/connect': async (req, res, user) => await connectPage(user),
  'POST /acars/connect': async (req, res, user, f) => {
    const lock = `connect:${user.id}`;
    if (!await reserveTry(lock)) return await connectPage(user, 'Too many wrong codes. Try again in 15 minutes.');
    if (!await approveCode(user.id, f.code)) {
      return await connectPage(user, "That code didn't match. Check the app, or press Log in there again for a new code.");
    }
    await loginSucceeded(lock);
    // Like other apps' "new sign-in" email: if someone tricked the pilot into typing their code, the pilot finds out.
    sendMail(user.email, `${VA_NAME} ACARS was connected to your account`, `${VA_NAME} ACARS on a computer was just connected to your ${VA_NAME} account.
If this was you, there's nothing to do.

If it wasn't, sign it out now: ${BASE_URL}/dashboard (ACARS apps > Sign out), then change your password.`)
      .catch(async (e) => await logError(e, 'ACARS connect email', user.id));
    return await connectPage(user, null, true);
  },
};
