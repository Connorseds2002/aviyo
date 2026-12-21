// Removing a passkey from the dashboard. Adding one and logging in with one is JSON: api/passkeys.js.
import { q } from '../../../core/db.js';
import { bad, redirect } from '../../../core/lib.js';
import { loginWays, isUnlocked } from '../../../core/auth.js';

export default {
  'POST /passkeys/delete': async (req, res, user, f) => {
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    if (await loginWays(user) < 2) bad('This is your only way to log in, so it cannot be removed.');
    await q('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(String(f.id), user.id);
    redirect(res, '/dashboard');
  },
};
