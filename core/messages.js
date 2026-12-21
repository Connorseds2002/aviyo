// Every Discord message the crew centre sends, in one place so the wording and look are easy to change.
// Each returns a Discord message ({ embeds }) for sendDiscordDm in external.js. Sent by the bot from DISCORD_BOT_TOKEN.
import { VA_NAME } from './brand.js';
import { BASE_URL, SUPPORT_URL } from './config.js';

const COLOURS = { info: 0x3b6fd8, good: 0x2ea043, bad: 0xe0384f, warn: 0xe3b341 };
// Pilots type their names and flight numbers. Discord would show [text](link) as a clickable link and *text* in bold, so the
// markdown characters are escaped with a backslash before such text goes into a message. An escaped [ can't start a link, so
// brackets are enough for links; parentheses stay as typed. Mentions are switched off in external.js, so a name can't ping.
const md = (text) => String(text ?? '').replace(/[\\`*_~|[\]<>#]/g, '\\$&');
// Links only when BASE_URL is a real address: Discord refuses the whole message if an embed link is relative.
const link = (path) => (/^https?:\/\//.test(BASE_URL) ? `${BASE_URL}${path}` : null);
const card = (colour, { title, description, fields = [], path }) => ({
  embeds: [{
    title, description, color: COLOURS[colour], url: path ? link(path) ?? undefined : undefined,
    fields: fields.filter(Boolean).map((f) => ({ inline: false, ...f, value: String(f.value).slice(0, 1024) })),
    footer: { text: `${VA_NAME} Crew Centre` }, timestamp: new Date().toISOString(),
  }],
});
const route = (p) => md(`${p.flight} · ${p.dep} → ${p.arr}`);
const metarBlock = (raw) => (raw ? `\`\`\`${raw}\`\`\`` : '_No METAR available right now._');

// Arrival weather briefing sent when ACARS estimates 30 minutes or less to touchdown.
// Landing airport includes METAR and TAF; the alternate is deliberately METAR-only.
const weatherBlock = (raw, missing) => raw || missing;
// IVAO controllers at the landing airport: "TWR · YSSY_TWR · 120.500", one per line.
const atcList = (atc) => atc.map((a) => [a.position, `**${a.callsign}**`, a.frequency].filter(Boolean).join(' · ')).join('\n');
// ATIS text as a code block that always closes, inside Discord's 1024-character field limit. Backticks can't end it early.
const atisBlock = (lines) => {
  const text = lines.join('\n').replace(/`/g, "'");
  return `\`\`\`${text.length > 1000 ? `${text.slice(0, 997)}...` : text}\`\`\``;
};

// `atc` (pilot on IVAO only): { atc: [...], atis } from ivaoAirportAtc in external.js. Without it the briefing is weather only.
export const arrivalBriefing = ({ callsign, dep, arr, etaMinutes, eta, arrMetar, arrTaf, altn, altnMetar, atc }) => ({
  embeds: [{
    title: '🛬 ARRIVAL WEATHER BRIEFING',
    description: `**${md(callsign)}**  ·  ${dep || '—'} → **${arr}**\nWeather information for your upcoming landing. Use current simulator and operational information when making decisions.`,
    color: 0x24476b,
    fields: [
      { name: 'ESTIMATED ARRIVAL', value: `**${etaMinutes} min** remaining\nETA **${eta}**`, inline: true },
      { name: 'LANDING AIRPORT', value: `**${arr}**`, inline: true },
      { name: `LANDING AIRPORT · METAR · ${arr}`, value: weatherBlock(arrMetar, '_METAR currently unavailable_') },
      { name: `LANDING AIRPORT · TAF · ${arr}`, value: weatherBlock(arrTaf, '_TAF currently unavailable_') },
      altn && { name: `ALTERNATE AIRPORT · METAR · ${altn}`, value: weatherBlock(altnMetar, '_Alternate METAR currently unavailable_') },
      atc?.atc?.length && { name: `IVAO ATC ONLINE · ${arr}`, value: atcList(atc.atc) },
      atc?.atis?.lines?.length && { name: `IVAO ATIS · ${atc.atis.callsign}${atc.atis.revision ? ` · INFORMATION ${atc.atis.revision}` : ''}`, value: atisBlock(atc.atis.lines) },
    ].filter(Boolean).map((field) => ({ ...field, value: String(field.value).slice(0, 1024) })),
    footer: { text: `${VA_NAME} Crew Centre  •  Flight simulation information only` },
    timestamp: new Date().toISOString(),
  }],
});

// Staff rejected a flight (Admin > Overview), or a review rule set to reject did when it was filed (reviewed_by null).
export const flightRejected = (p, reason) => card('bad', {
  title: `Flight not accepted: ${route(p)}`,
  description: p.reviewed_by == null ? `PIREP #${p.id} was rejected automatically by a review rule.` : `Staff have reviewed PIREP #${p.id} and couldn't accept it.`,
  path: '/dashboard',
  fields: [
    { name: 'Reason', value: `> ${reason.replace(/\n/g, '\n> ')}` },
    { name: 'Flight', value: `${p.flight_time_min} min${p.landing_rate != null ? ` · landing ${p.landing_rate} fpm` : ''}${p.aircraft ? ` · ${p.aircraft}` : ''}` },
    { name: 'Think this is a mistake?', value: `[Open a support ticket](${SUPPORT_URL}) and include **PIREP #${p.id}**. A different staff member will look at it.` },
  ],
});

// Staff accepted a flight that was rejected, usually after a support ticket (Admin > Overview).
export const appealAccepted = (p, note) => card('good', {
  title: `Appeal accepted: ${route(p)} now counts`,
  description: `PIREP #${p.id} has been accepted and counts towards your hours, points and tours.`,
  path: '/dashboard',
  fields: [{ name: 'From staff', value: `> ${note.replace(/\n/g, '\n> ')}` }],
});

// A new ACARS version is live (Admin > Overview, "Announce to members"). Short on purpose: what's new is on the website.
export const acarsRelease = (version) => card('info', {
  title: `✈️ ${VA_NAME} ACARS ${version} is out`,
  description: `Open ${VA_NAME} ACARS and it will offer the update, or download it from the crew centre. See the website for what's new in ${version}.`,
  path: '/acars',
});

// To staff (DISCORD_STAFF_WEBHOOK) when an ACARS flight or claim is filed and waits for review, or a review rule rejected it.
export const staffAlert = (p, pilot) => card(p.status === 'rejected' ? 'bad' : 'warn', {
  title: `PIREP #${p.id} ${md(`${p.flight} ${p.dep}→${p.arr}`)} ${p.status === 'rejected' ? 'was auto-rejected' : 'waits for review'}`,
  description: p.status === 'rejected' ? `Auto-rejected: ${md(p.reject_reason)}` : `Waits for review: ${md(p.review_reasons)}`,
  path: '/admin',
  fields: [{ name: 'Pilot', value: md(pilot) }],
});

// To staff (DISCORD_STAFF_WEBHOOK) when a pilot sends a message from ACARS during a flight. The reply is on Admin > Pilot messages.
export const flightMessage = (m, pilot) => card('warn', {
  title: `✉️ ${md(m.kind)} from ${md(pilot)}`,
  description: md(m.body),
  path: '/admin/messages',
  fields: [{ name: 'Flight', value: md(`${m.dep} → ${m.arr}`) }],
});

// To members (DISCORD_FLIGHTS_WEBHOOK) when a pilot files a flight with ACARS that wasn't auto-rejected.
export const flightLanded = (p, pilot) => card('good', {
  title: `🛬 ${md(pilot)} landed ${route(p)}`,
  fields: [
    { name: 'Flight', value: [`${Math.floor(p.flight_time_min / 60)}h ${String(p.flight_time_min % 60).padStart(2, '0')}m`,
      md(p.aircraft), p.landing_rate != null ? `landing ${Math.round(p.landing_rate)} fpm` : null, md(p.network)].filter(Boolean).join(' · ') },
  ],
});

// A pilot's request to bring hours and points over from vAMSYS was reviewed (Admin > Transfers). `t` is the transfers row.
export const transferReviewed = (t) => {
  const outcome = {
    approved: ['good', '✅ vAMSYS hours transfer approved', `**${t.approved_hours} hours** and **${t.approved_points} points** have been added to your crew centre record and count towards your rank.`],
    changes: ['warn', '✏️ vAMSYS hours transfer: please check it', 'Staff need something fixed before they can approve your transfer. Open your dashboard, change it and send it again. Your account works as normal meanwhile.'],
    rejected: ['bad', 'vAMSYS hours transfer not approved', `Staff couldn't approve your request. Your account works as normal, and you can [open a support ticket](${SUPPORT_URL}) if you think this is a mistake.`],
  }[t.status];
  if (t.revoked) outcome.splice(0, 3, 'bad', 'vAMSYS hours transfer taken back', `Staff have removed the **${t.approved_hours} hours** and **${t.approved_points} points** added from vAMSYS. Your rank is updated to match. [Open a support ticket](${SUPPORT_URL}) if you think this is a mistake.`);
  return card(outcome[0], {
    title: outcome[1], description: outcome[2], path: '/dashboard',
    fields: [t.staff_note && { name: t.status === 'approved' ? 'From staff' : t.status === 'changes' ? 'What to change' : 'Reason', value: `> ${md(t.staff_note).replace(/\n/g, '\n> ')}` }],
  });
};

// To staff (DISCORD_STAFF_WEBHOOK) when a pilot asks for their vAMSYS hours and points.
export const transferRequested = (t, pilot) => card('warn', {
  title: `vAMSYS hours transfer waits for review: ${md(pilot)}`,
  description: `Asks for ${t.hours} hours and ${t.points} points${t.old_id ? ` (vAMSYS ID ${md(t.old_id)})` : ''}.`,
  path: '/admin/transfers',
});
