// Messages a pilot sends from vQFA ACARS during a flight (a go-around, a diversion, a maintenance request...).
// Staff read them on Admin > Pilot messages and in the staff channel on Discord, and reply there. The reply shows in the app
// and on the pilot's dashboard, next to the PIREP once the flight is filed.
import { q } from './db.js';
import { DISCORD } from './config.js';
import { HttpError, bad } from './lib.js';
import { pilotId } from './data.js';
import { postWebhook } from './external.js';
import { logError } from './errors.js';
import { flightMessage } from './messages.js';

export const MESSAGE_KINDS = { go_around: 'Go-around', diversion: 'Diversion', maintenance: 'Maintenance request', other: 'Something else' };
const MAX_CHARS = 500;
const LIMIT = 10, LIMIT_MINUTES = 15; // messages per pilot in that time: a stuck button can't flood staff

// One line of plain text: control characters and line breaks become spaces.
const clean = (text) => String(text ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim();

// A message for the flight the pilot is flying now (their live position, from the app's updates). Refuses when not flying.
export async function sendFlightMessage(user, f) {
  const flight = await q('SELECT dep, arr FROM positions WHERE user_id = ?').get(user.id);
  if (!flight) bad('Connect the simulator first: a message goes with the flight it is reporting.');
  if (!Object.hasOwn(MESSAGE_KINDS, f.kind)) bad('Pick what the message is about.');
  const body = clean(f.body);
  if (!body || body.length > MAX_CHARS) bad(`Write a message of 1 to ${MAX_CHARS} characters.`);
  const recent = (await q('SELECT COUNT(*) AS n FROM flight_messages WHERE user_id = ? AND created > ?').get(user.id, Date.now() - LIMIT_MINUTES * 60e3)).n;
  if (recent >= LIMIT) throw new HttpError(429, `Too many messages: wait a few minutes before sending another.`);
  const id = Number((await q('INSERT INTO flight_messages (user_id, dep, arr, kind, body, created) VALUES (?, ?, ?, ?, ?, ?)')
    .run(user.id, flight.dep, flight.arr, f.kind, body, Date.now())).lastInsertRowid);
  if (DISCORD.staffWebhook) {
    const alert = { kind: MESSAGE_KINDS[f.kind], body, dep: flight.dep, arr: flight.arr };
    postWebhook(DISCORD.staffWebhook, flightMessage(alert, `${user.name} (${pilotId(user)})`)).catch(async (e) => await logError(e, 'flight message staff alert on Discord', user.id));
  }
  return id;
}

// A flight attempt is from /api/acars/flight/start to filing or /api/acars/abort. Starting or aborting one closes the pilot's
// open messages, so the open ones are always from the flight being flown, and only those go with its PIREP.
export async function closeFlightMessages(userId) {
  await q('UPDATE flight_messages SET closed = ? WHERE user_id = ? AND pirep_id IS NULL AND closed IS NULL').run(Date.now(), userId);
}

// Called when the pilot files the flight: the messages sent during this attempt go with the PIREP.
export async function attachFlightMessages(userId, pirepId) {
  await q('UPDATE flight_messages SET pirep_id = ? WHERE user_id = ? AND pirep_id IS NULL AND closed IS NULL').run(pirepId, userId);
}

// The pilot's latest messages, with staff's replies and the PIREP they went with (closed: that flight was never filed).
export const pilotMessages = async (userId) => (await q(`SELECT id, kind, body, dep, arr, created, pirep_id, closed, staff_reply FROM flight_messages
  WHERE user_id = ? ORDER BY id DESC LIMIT 20`).all(userId)).map((m) => ({ ...m, label: MESSAGE_KINDS[m.kind] }));

// Staff view: newest first, with the pilot's name.
export const staffMessages = async () => (await q(`SELECT m.id, m.user_id, m.kind, m.body, m.dep, m.arr, m.created, m.pirep_id, m.closed, m.staff_reply, m.replied, u.name
  FROM flight_messages m JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 200`).all()).map((m) => ({ ...m, label: MESSAGE_KINDS[m.kind] }));

// Staff answer, or change their answer. The pilot sees it in ACARS and on the dashboard.
export async function replyToMessage(id, staff, text) {
  const reply = clean(text);
  if (!reply || reply.length > MAX_CHARS) bad(`Write a reply of 1 to ${MAX_CHARS} characters.`);
  if (!(await q('UPDATE flight_messages SET staff_reply = ?, replied = ?, replied_by = ? WHERE id = ?').run(reply, Date.now(), staff.id, id)).changes) {
    throw new HttpError(404, 'That message is gone.');
  }
}
