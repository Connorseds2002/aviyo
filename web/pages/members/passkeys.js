// Removing a passkey from the dashboard. Adding one and logging in with one is JSON: api/passkeys.js.
import { bad, redirect } from '../../../core/lib.js';
import { removeLoginWay, isUnlocked } from '../../../core/auth.js';

export default {
  'POST /passkeys/delete': async (req, res, user, f) => {
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    await removeLoginWay(user.id, 'This is your only way to log in, so it cannot be removed.',
      async (tx) => await tx('DELETE FROM passkeys WHERE id = ? AND user_id = ?').run(String(f.id), user.id));
    redirect(res, '/dashboard');
  },
};
