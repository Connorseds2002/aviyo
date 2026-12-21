// Designed emails: the vQFA layout (HTML that works in Gmail, Outlook and Apple Mail) plus a plain-text version of each.
// Each builder returns { subject, text, html } for sendMail in mail.js. Everything a pilot or staff member typed goes
// through html`...`, which escapes it. Mail apps ignore <style> and outside CSS, so every style is inline, and the
// layout is tables, the only thing Outlook lays out reliably. No images: many mail apps block them until asked.
import { ART, VA_NAME } from './brand.js';
import { BASE_URL, SUPPORT_URL, PREFIX } from './config.js';
import { html } from './lib.js';

const BRAND = '#0033bd', INK = '#16181d', MUTED = '#5b6070', LINE = '#e4e6eb', PAPER = '#f3f4f6';
const FONT = "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const TONES = {
  good: { fg: '#1a7f37', bg: '#e8f5ec', label: 'Approved' },
  warn: { fg: '#8a5a00', bg: '#fff4d6', label: 'Action needed' },
  bad: { fg: '#b42318', bg: '#fdecea', label: 'Not approved' },
  info: { fg: '#1d4ed8', bg: '#e8efff', label: 'Update' },
};
// Links only to a real address: in a mail app a relative link goes nowhere.
const url = (path) => (/^https?:\/\//.test(BASE_URL) ? `${BASE_URL}${path}` : null);
// The vQFA logo (the same as the ACARS app's), served by the crew centre. Shown as "vQFA" text until the mail app loads images.
const LOGO = ART.banner && url('/logo.png');

const button = (label, href) => (href ? html`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 8px">
<tr><td bgcolor="${BRAND}" style="border-radius:6px">
<a href="${href}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:6px">${label} &#8594;</a>
</td></tr></table>` : '');

// A box of label / value rows, like a boarding pass stub.
const details = (rows) => html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
 style="margin:24px 0;border:1px solid ${LINE};border-radius:8px;border-collapse:separate">
${rows.filter(Boolean).map(([k, v], i) => html`<tr>
<td style="padding:12px 16px;font-family:${FONT};font-size:13px;color:${MUTED};text-transform:uppercase;letter-spacing:.06em;${i ? `border-top:1px solid ${LINE};` : ''}">${k}</td>
<td align="right" style="padding:12px 16px;font-family:${FONT};font-size:15px;font-weight:600;color:${INK};white-space:nowrap;${i ? `border-top:1px solid ${LINE};` : ''}">${v}</td></tr>`)}
</table>`;

const note = (title, text, tone) => (text ? html`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 8px">
<tr><td style="padding:14px 18px;background:${TONES[tone].bg};border-left:4px solid ${TONES[tone].fg};border-radius:4px;font-family:${FONT}">
<div style="font-size:12px;font-weight:700;color:${TONES[tone].fg};text-transform:uppercase;letter-spacing:.06em;margin-bottom:6px">${title}</div>
<div style="font-size:15px;line-height:1.55;color:${INK};white-space:pre-line">${text}</div></td></tr></table>` : '');

const para = (text) => html`<p style="margin:0 0 16px;font-family:${FONT};font-size:16px;line-height:1.6;color:${INK}">${text}</p>`;

// The frame every designed email shares: brand-colour header, white card, footer. `preview` is the line mail apps show
// next to the subject in the inbox.
export function layout({ preview, tone, label, heading, body }) {
  const t = TONES[tone];
  return `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${heading}</title></head>
<body style="margin:0;padding:0;background:${PAPER}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${PAPER}">${preview}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PAPER}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px">
<tr><td bgcolor="#ffffff" style="padding:22px 32px;border:1px solid ${LINE};border-bottom:0;border-radius:10px 10px 0 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td>${LOGO ? html`<img src="${LOGO}" width="210" height="69" alt="${VA_NAME}" style="display:block;border:0;width:210px;height:auto;font-family:${FONT};font-size:24px;font-weight:800;color:${BRAND}">`
    : html`<span style="font-family:${FONT};font-size:26px;font-weight:800;color:${BRAND};letter-spacing:-.02em">${VA_NAME}</span>`}</td>
<td align="right" style="font-family:${FONT};font-size:12px;font-weight:700;color:${BRAND};text-transform:uppercase;letter-spacing:.14em">Crew Centre</td>
</tr></table></td></tr>
<tr><td bgcolor="${BRAND}" style="height:5px;line-height:5px;font-size:0">&nbsp;</td></tr>
<tr><td bgcolor="#ffffff" style="padding:36px 32px 32px;border-left:1px solid ${LINE};border-right:1px solid ${LINE}">
<span style="display:inline-block;padding:5px 12px;border-radius:999px;background:${t.bg};color:${t.fg};font-family:${FONT};font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.08em">${label ?? t.label}</span>
<h1 style="margin:16px 0 20px;font-family:${FONT};font-size:24px;line-height:1.3;font-weight:700;color:${INK}">${heading}</h1>
${body}
<p style="margin:28px 0 0;font-family:${FONT};font-size:16px;line-height:1.6;color:${INK}">Blue skies,<br><b>The ${VA_NAME} Crew Centre team</b></p>
</td></tr>
<tr><td bgcolor="#ffffff" style="padding:0 32px;border-left:1px solid ${LINE};border-right:1px solid ${LINE}"><div style="height:4px;background:${BRAND};border-radius:2px;width:56px"></div></td></tr>
<tr><td bgcolor="#ffffff" style="padding:20px 32px 28px;border:1px solid ${LINE};border-top:0;border-radius:0 0 10px 10px;font-family:${FONT};font-size:13px;line-height:1.6;color:${MUTED}">
Questions? <a href="${SUPPORT_URL}" style="color:${BRAND};text-decoration:underline">Open a support ticket</a> and our staff will help.<br>
You're getting this because you have a ${VA_NAME} Crew Centre account.<br>
${VA_NAME} is a virtual airline for flight simulation, not affiliated with any real-world airline.
</td></tr></table></td></tr></table></body></html>`.text}`;
}

// One designed email from its parts. `e`: { subject, preview, tone, label?, heading, lines[], rows[[k, v]], noteTitle, after, cta }.
// `noteText`: staff's note (optional). `link`: the button's address (null = no button).
function build(e, noteText, link) {
  const body = html`${e.lines.map(para)}${e.rows?.length ? details(e.rows) : ''}${note(e.noteTitle, noteText, e.tone)}
<div style="height:8px"></div>${e.after ? para(e.after) : ''}${button(e.cta, link)}`;
  const text = [
    ...e.lines, '',
    ...(e.rows ?? []).map(([k, v]) => `${k}: ${v}`),
    ...(noteText ? ['', `${e.noteTitle}: ${noteText}`] : []),
    ...(e.after ? ['', e.after] : []),
    ...(link ? ['', `${e.cta}: ${link}`] : []),
    '', 'Blue skies,', `The ${VA_NAME} Crew Centre team`, '', `Questions? Open a support ticket: ${SUPPORT_URL}`,
  ].join('\n');
  return { subject: e.subject, text, html: layout({ preview: e.preview, tone: e.tone, label: e.label, heading: e.heading, body }) };
}

const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || 'there';

const hrs = (n) => `${Number(n).toLocaleString('en-AU', { maximumFractionDigits: 1 })} hrs`;
const pts = (n) => `${Number(n).toLocaleString('en-AU')} pts`;

// To the pilot when staff review their vAMSYS hours transfer (Admin > vAMSYS transfers). `t`: transfers row + name.
export function transferEmail(t) {
  const first = firstName(t.name);
  const ref = `${PREFIX}-TR${String(t.id).padStart(4, '0')}`;
  const dash = url('/dashboard');
  const asked = `${hrs(t.hours)} / ${pts(t.points)}`;
  const e = {
    approved: {
      subject: `Welcome aboard: your vAMSYS hours are now on your ${VA_NAME} record`,
      preview: `${hrs(t.approved_hours)} and ${pts(t.approved_points)} have been added to your logbook.`,
      tone: 'good', heading: 'Your vAMSYS hours have been transferred',
      lines: [`Good news, ${first}! Our staff have checked your vAMSYS history and added it to your ${VA_NAME} logbook. It already counts towards your rank, so you may find yourself with new stripes.`],
      rows: [['Reference', ref], ['Requested', asked], ['Hours added', hrs(t.approved_hours)], ['Points added', pts(t.approved_points)]],
      noteTitle: 'A note from staff',
      after: 'Thanks for flying with us. We look forward to seeing you on the network.',
      cta: 'View my logbook',
    },
    changes: {
      subject: 'Action needed: please update your vAMSYS hours transfer',
      preview: 'Staff need one thing fixed before they can approve your transfer.',
      tone: 'warn', heading: 'Your transfer needs a quick update',
      lines: [`Hi ${first}, thanks for sending your vAMSYS hours. Before we can approve them, our staff need something changed. Their note is below.`],
      rows: [['Reference', ref], ['Requested', asked], ['Status', 'Waiting for your update']],
      noteTitle: 'What to change',
      after: 'Open your dashboard, update the request and send it again. Your account works as normal in the meantime, so keep flying!',
      cta: 'Update my request',
    },
    revoked: {
      subject: 'Your vAMSYS hours transfer has been taken back',
      preview: `${hrs(t.approved_hours)} and ${pts(t.approved_points)} have been removed from your record.`,
      tone: 'bad', label: 'Taken back', heading: 'Your transferred hours have been removed',
      lines: [`Hi ${first}, our staff have taken another look at your vAMSYS hours transfer and have removed it from your ${VA_NAME} record. Your rank has been updated to match.`],
      rows: [['Reference', ref], ['Hours removed', hrs(t.approved_hours)], ['Points removed', pts(t.approved_points)]],
      noteTitle: 'Reason',
      after: `Your flights with ${VA_NAME} are not affected and you can keep flying as normal. You can send a new request from your dashboard, or open a support ticket if you think we have made a mistake.`,
      cta: 'Go to my dashboard',
    },
    rejected: {
      subject: 'Update on your vAMSYS hours transfer',
      preview: "We weren't able to approve your transfer request.",
      tone: 'bad', heading: "We couldn't approve your transfer",
      lines: [`Hi ${first}, thanks for your patience. Our staff have reviewed your vAMSYS hours transfer, and unfortunately we weren't able to approve it this time.`],
      rows: [['Reference', ref], ['Requested', asked], ['Status', 'Not approved']],
      noteTitle: 'Reason',
      after: "Your account is not affected and you can keep flying as normal. You can send a new request from your dashboard, or open a support ticket if you think we've made a mistake.",
      cta: 'Go to my dashboard',
    },
  }[t.revoked ? 'revoked' : t.status];
  return build(e, t.staff_note, dash);
}

// To a new pilot once their email is confirmed. `u`: users row; `pilotId`: e.g. QFA0042.
export function welcomeEmail(u, pilotId) {
  return build({
    subject: `Welcome to ${VA_NAME}, ${firstName(u.name)}! Your pilot ID is ${pilotId}`,
    preview: `Your pilot ID is ${pilotId}. Here's how to get your first flight in the logbook.`,
    tone: 'info', label: 'Welcome aboard', heading: `Welcome to the ${VA_NAME} family`,
    lines: [`Hi ${firstName(u.name)}, a warm welcome from all of us at ${VA_NAME}! We're thrilled to have you on the team.`,
      'Your crew centre account is ready. Here is your pilot ID: use it as your callsign and quote it whenever you talk to staff.'],
    rows: [['Pilot ID', pilotId], ['Name', u.name], ['Joined', new Date(u.created ?? Date.now()).toISOString().slice(0, 10)]],
    after: `Getting started: book a flight on the crew centre, download ${VA_NAME} ACARS, and fly it on VATSIM, IVAO or offline. Join our Discord to meet the crew and link your account from your dashboard.`,
    cta: 'Book my first flight',
  }, null, url('/book'));
}

const flightRows = (p) => [
  ['PIREP', `#${p.id}`], ['Flight', `${p.flight} · ${p.dep} → ${p.arr}`],
  ['Flight time', `${Math.floor(p.flight_time_min / 60)}h ${String(p.flight_time_min % 60).padStart(2, '0')}m`],
  p.aircraft && ['Aircraft', p.aircraft], p.landing_rate != null && ['Landing', `${Math.round(p.landing_rate)} fpm`],
].filter(Boolean);

// A filed flight waits for staff review. `p`: pireps row; `name`: the pilot's name.
export const pirepReviewEmail = (p, name) => build({
  subject: `PIREP #${p.id} ${p.flight} ${p.dep}-${p.arr} is with our staff for review`,
  preview: "Your flight has been filed and a staff member will check it shortly.",
  tone: 'info', label: 'In review', heading: 'Your flight is being reviewed',
  lines: [`Hi ${firstName(name)}, thanks for flying with ${VA_NAME}! Your flight report has been received and selected for a check by our Flight Operations team. This is routine and happens to many flights.`],
  rows: flightRows(p),
  after: "There's nothing you need to do. We'll email you as soon as it's been reviewed, and you can keep flying in the meantime.",
  cta: 'View my PIREPs',
}, null, url('/dashboard'));

// Staff decided on a flight, or a review rule rejected it, or an appeal was accepted. `p`: pireps row (status accepted|rejected).
export function pirepOutcomeEmail(p, name, { appeal = false, note: staffNote = null } = {}) {
  const ok = p.status === 'accepted';
  return build(ok ? {
    subject: `${appeal ? 'Appeal accepted' : 'PIREP accepted'}: #${p.id} ${p.flight} ${p.dep}-${p.arr}`,
    preview: 'Your flight now counts towards your hours, points and rank.',
    tone: 'good', label: appeal ? 'Appeal accepted' : 'Accepted', heading: appeal ? 'Good news: your appeal was accepted' : 'Your flight has been accepted',
    lines: [`Great flying, ${firstName(name)}! Our staff have reviewed your flight and it has been accepted. It now counts towards your hours, points, rank and tours.`],
    rows: [...flightRows(p), p.points != null && ['Points earned', `${p.points} pts`]].filter(Boolean),
    noteTitle: 'A note from staff', after: `Thanks for flying with ${VA_NAME}. See you on the next one!`, cta: 'View this flight',
  } : {
    subject: `PIREP not accepted: #${p.id} ${p.flight} ${p.dep}-${p.arr}`,
    preview: "We weren't able to accept your flight. The reason is inside.",
    tone: 'bad', label: 'Not accepted', heading: "We couldn't accept your flight",
    lines: [`Hi ${firstName(name)}, our staff have reviewed your flight report and unfortunately it couldn't be accepted this time.`],
    rows: flightRows(p),
    noteTitle: 'Reason',
    after: `If you think this is a mistake, open a support ticket and quote PIREP #${p.id}. A different staff member will look at it.`,
    cta: 'View this flight',
  }, ok ? staffNote : (p.reject_reason || staffNote), url(`/pirep?id=${p.id}`)); // the flight's page: its comments and staff's notes
}

// A pilot hasn't flown for a while (Admin > Settings, set by the CEO and DCEO). `days`: the setting.
export const inactivityEmail = (u, pilotId, days) => build({
  subject: `We miss you, ${firstName(u.name)}! Time for your next ${VA_NAME} flight?`,
  preview: `It's been over ${days} days since your last flight with us.`,
  tone: 'warn', label: 'We miss you', heading: 'Your seat in the flight deck is waiting',
  lines: [`Hi ${firstName(u.name)}, we noticed it's been more than ${days} days since your last flight with ${VA_NAME}, and the crew room isn't the same without you.`,
    'Life gets busy, we understand. Whenever you are ready, there are routes waiting for you on the crew centre.'],
  rows: [['Pilot ID', pilotId], ['Last flight', u.last_flight ? new Date(u.last_flight).toISOString().slice(0, 10) : 'None yet']],
  after: 'If you need a break, let our staff know with a support ticket so we can keep your place. We hope to see you back in the skies soon!',
  cta: 'Find a flight',
}, null, url('/book'));
