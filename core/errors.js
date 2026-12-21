// The error log: every unexpected error gets a short code (e.g. "7F3A2C") that the pilot or staff member sees,
// and the details go into the `errors` table, which full admins read at Admin > Errors.
// So when someone says "I got error 7F3A2C", search for that code there.
import { randomBytes } from 'node:crypto';
import { q } from './db.js';

const KEEP_DAYS = 30;

// Saves the error and returns its code. `where` says what was happening ("POST /verify", "daily backup", "sending email").
export async function logError(error, where, userId = null) {
  const code = randomBytes(3).toString('hex').toUpperCase();
  console.error(`[error ${code}] ${where}${userId ? ` (user ${userId})` : ''}:`, error);
  try {
    await q('DELETE FROM errors WHERE at < ?').run(Date.now() - KEEP_DAYS * 86400e3);
    await q('INSERT INTO errors (code, at, where_, user_id, message, stack) VALUES (?, ?, ?, ?, ?, ?)')
      .run(code, Date.now(), where, userId, String(error?.message ?? error).slice(0, 500), String(error?.stack ?? '').slice(0, 4000));
  } catch (e) {
    console.error('Could not save the error to the error log:', e); // e.g. the database itself is broken; the console line above still has it
  }
  return code;
}

// What the pilot or staff member sees: plain words plus the code to pass on.
export const errorMessage = (code) => `Something went wrong on our side (error code ${code}). Try again, and if it keeps happening, send this code to staff.`;
