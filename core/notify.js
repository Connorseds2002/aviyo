// Emails to pilots about their account and flights, in the designed layout (emails.js). Sent in the background:
// a mail problem goes to the error log (Admin > Errors) and never stops the action that caused it.
// Only to confirmed email addresses, so nothing goes to an address the pilot hasn't proved is theirs.
import { q } from './db.js';
import { isEmail } from './lib.js';
import { sendMail } from './mail.js';
import { logError } from './errors.js';
import { pilotId } from './data.js';
import { welcomeEmail, pirepReviewEmail, pirepOutcomeEmail, inactivityEmail } from './emails.js';

export function emailPilot(u, mail, what) {
  if (!u?.email_verified || !isEmail(u.email)) return;
  sendMail(u.email, mail.subject, mail.text, mail.html).catch(async (e) => await logError(e, what, u.id));
}

// Once per pilot, when their email is first confirmed (or at sign-up with an address Google already confirmed).
// Accounts from before this existed are marked as welcomed in db.js, so they aren't sent one.
export async function welcome(userId) {
  if (!(await q('UPDATE users SET welcomed = ? WHERE id = ? AND welcomed IS NULL AND email_verified IS NOT NULL').run(Date.now(), userId)).changes) return;
  const u = await q('SELECT * FROM users WHERE id = ?').get(userId);
  emailPilot(u, welcomeEmail(u, pilotId(u)), 'welcome email');
}

const pirepAndPilot = async (pirepId) => {
  const p = await q('SELECT * FROM pireps WHERE id = ?').get(pirepId);
  return [p, p && await q('SELECT * FROM users WHERE id = ?').get(p.user_id)];
};

// A filed flight went to the review queue.
export async function pirepInReview(pirepId) {
  const [p, u] = await pirepAndPilot(pirepId);
  if (p?.status === 'pending') emailPilot(u, pirepReviewEmail(p, u.name), 'PIREP review email');
}

// Accepted or rejected after review, rejected by a rule, or accepted on appeal (`appeal`, with staff's `note`).
export async function pirepDecided(pirepId, opts = {}) {
  const [p, u] = await pirepAndPilot(pirepId);
  if (p && ['accepted', 'rejected'].includes(p.status)) emailPilot(u, pirepOutcomeEmail(p, u.name, opts), 'PIREP outcome email');
}

// ---------- inactivity reminders ----------
// Admin > Settings (CEO and DCEO): on/off and how many days without a flight count as inactive.
export const setting = async (key, fallback = null) => (await q('SELECT value FROM settings WHERE `key` = ?').get(key))?.value ?? fallback;
export const setSetting = async (key, value) => await q('INSERT INTO settings (`key`, value) VALUES (?, ?) AS new ON DUPLICATE KEY UPDATE value = new.value').run(key, String(value));
export const inactivitySettings = async () => ({ enabled: await setting('inactivity_enabled', '0') === '1', days: Number(await setting('inactivity_days', '30')) });

// Pilots with no flight filed (or, before their first, no sign-up) in `days`, who haven't been reminded since.
// One reminder per quiet spell: flying again starts a new one. Suspended pilots and unconfirmed emails are skipped.
export async function inactivePilots(days, now = Date.now(), limit = 50) {
  return await q(`SELECT * FROM (SELECT u.*, (SELECT MAX(created) FROM pireps WHERE user_id = u.id) last_flight FROM users u
              WHERE u.suspended = 0 AND u.email_verified IS NOT NULL) inactive
            WHERE COALESCE(last_flight, created) < ?
              AND (inactive_emailed IS NULL OR inactive_emailed < COALESCE(last_flight, created))
            ORDER BY id LIMIT ?`).all(now - days * 86400e3, limit);
}

// Runs every hour (server.js). Returns how many were reminded.
export async function remindInactive(now = Date.now()) {
  const { enabled, days } = await inactivitySettings();
  if (!enabled || !(days >= 1)) return 0;
  const pilots = await inactivePilots(days, now);
  for (const u of pilots) {
    await q('UPDATE users SET inactive_emailed = ? WHERE id = ?').run(now, u.id);
    emailPilot(u, inactivityEmail(u, pilotId(u), days), 'inactivity email');
  }
  return pilots.length;
}
