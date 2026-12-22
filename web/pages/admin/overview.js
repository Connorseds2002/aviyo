// Admin home: stats, and the queue of flights and claims waiting for review.
import { VA_NAME, VA_SLUG } from '../../../core/brand.js';
import { readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DISCORD, SUPPORT_URL } from '../../../core/config.js';
import { q } from '../../../core/db.js';
import { HttpError, html, send, redirect, bad, toId, when, found } from '../../../core/lib.js';
import { BACKUP_DIR, copyDatabase } from '../../../core/backup.js';
import { permsOf, need, randomToken, isUnlocked } from '../../../core/auth.js';
import { reportTable, postButton, flightLog, flightScore, telemetryLine, commentThread } from '../../views.js';
import { postWebhook, syncRank } from '../../../core/external.js';
import { tellPilot, addComment, commentText, pirepComments } from '../../../core/pireps.js';
import { pirepDecided, setting, setSetting } from '../../../core/notify.js';
import { acarsVersion, pilotId } from '../../../core/data.js';
import { pullFromGitHub } from '../../../core/acars-pull.js';
import { logError } from '../../../core/errors.js';

let pulling = false; // a GitHub pull is running in the background
import { flightRejected, appealAccepted, acarsRelease } from '../../../core/messages.js';
import { adminPage } from './sections.js';
import { otherReviewers, isOwner } from '../../../core/staff.js';

// May this reviewer decide their own flights? The owner may; anyone else only while nobody else can review (or they'd wait for ever).
const mayDecideOwn = async (user) => isOwner(user) || !(await otherReviewers(user.id)).length;

// Full admins: tell members on Discord that the ACARS version now live on this server is out. Once per version.
async function releaseCard() {
  const version = acarsVersion();
  const sent = version && await q('SELECT at FROM announced WHERE version = ?').get(version);
  let last = null;
  try { last = JSON.parse(await setting('acars_pull', 'null')); } catch { /* an unreadable note is just not shown */ }
  return html`<section class="card"><h3>ACARS release</h3>
<p>Live on this server: <b>${version ?? 'nothing published yet'}</b>${sent ? html` · announced to members ${when(sent.at)}` : ''}.</p>
${pulling ? html`<p><b>Updating from GitHub now…</b> Reload in a minute.</p>`
  : last ? html`<p class="${last.ok ? 'muted' : 'error'}">Last Update from GitHub, ${when(last.at)}: ${last.ok
    ? (last.unchanged ? `already on ${last.version}, nothing new.` : `published ${last.version}.`)
    : html`<b>failed</b>. See <a href="/admin/errors">Admin → Errors</a>. If the repository is private, the token may be missing or expired.`}</p>` : ''}
<p>${postButton('/admin/acars-from-github', {}, 'Update from GitHub', 'alt', 'Download the newest ACARS release from GitHub and publish it to pilots?')}
<span class="muted">Takes the installer from the newest GitHub release (made by the ACARS build). Pilots get it the next time they open the app.</span></p>
${!DISCORD.membersWebhook ? html`<p class="muted">Set DISCORD_MEMBERS_WEBHOOK to announce new versions on Discord.</p>`
    : version && !sent ? postButton('/admin/announce-acars', {}, `Announce ${version} to members`, '', `Post "${VA_NAME} ACARS ${version} is out" to members on Discord?`) : ''}
</section>`;
}

// Full admins only: the file holds every pilot's email, password hash and ACARS API key.
async function backupCard(req) {
  const taken = Number(await setting('backup_downloaded', 0));
  const days = taken ? Math.floor((Date.now() - taken) / 86400000) : null;
  const latest = readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.sql')).sort().at(-1);
  return html`<section class="card"><h3>Backups</h3>
<p>A copy of the database is saved every day (last 14 kept) in <code>${BACKUP_DIR}</code>, on the same disk as the database.
Latest: ${latest || 'none yet'}.</p>
<p>That won't survive losing the disk, so download a copy now and then and keep it somewhere else.</p>
<p class="${days !== null && days <= 30 ? 'muted' : 'error'}">${days === null ? 'No copy has been downloaded yet.'
  : `Last downloaded ${when(taken)}.`}${days === null || days > 30 ? ' Download one now and keep it off this server.' : ''}</p>
<p>${await isUnlocked(req) ? html`<a class="btn" href="/admin/backup" download>Download a backup now</a>`
    : html`To download one, <a href="/account">open account settings</a> with your password first, then come back here within 10 minutes.`}</p></section>`;
}

// Changes a decided flight: accepted -> rejected, or rejected -> accepted (an appeal). text: the reason or note, kept as a staff comment.
// Never your own flight unless you're the only reviewer, and whoever rejected a flight can't accept it on appeal (another reviewer does).
// No email: after the first decision the pilot is answered in their support ticket. The Discord DM and the flight's page say what changed.
async function changeDecision(user, id, to, text) {
  const alone = await mayDecideOwn(user) ? 1 : 0;
  const from = to === 'accepted' ? 'rejected' : 'accepted';
  const done = (await q(`UPDATE pireps SET status = ?, reject_reason = ?, reviewed_by = ?
      WHERE id = ? AND status = ? AND (user_id != ? OR ?) AND (? = 'rejected' OR reviewed_by IS NULL OR reviewed_by != ? OR ?)`)
    .run(to, to === 'rejected' ? text.slice(0, 300) : null, user.id, id, from, user.id, alone, to, user.id, alone)).changes;
  if (!done) {
    bad(to === 'accepted'
      ? `PIREP #${id} isn't a rejected flight you can accept: it's not rejected, it's your own flight, or you rejected it (another staff member must).`
      : `PIREP #${id} isn't an accepted flight you can reject: it's not accepted, or it's your own flight.`);
  }
  await addComment(id, user.id, true, text, to);
  await tellPilot(id, (p) => (to === 'accepted' ? appealAccepted(p, text) : flightRejected(p, text)), to === 'accepted' ? 'appeal accepted DM' : 'rejected flight DM');
  await syncRank((await q('SELECT user_id FROM pireps WHERE id = ?').get(id)).user_id); // hours and points changed
}

// One PIREP in the admin centre: everything about it, its comments, and what this reviewer can do with it.
async function pirepPage(user, id) {
  const p = found(await q(`SELECT p.*, u.name, r.name reviewer FROM pireps p JOIN users u ON u.id = p.user_id
                           LEFT JOIN users r ON r.id = p.reviewed_by WHERE p.id = ?`).get(id), 'No such PIREP.');
  const alone = await mayDecideOwn(user);
  const mine = p.user_id === user.id && !alone; // reviewers don't decide their own flights while someone else can
  const row = (label, value) => html`<tr><th scope="row">${label}</th><td>${value}</td></tr>`;
  const decided = p.status !== 'pending';
  const noEmail = html`<p class="muted">No email is sent for a change after the first decision: answer the pilot in their support ticket.
They get your note on Discord (if linked) and see it on the flight's page.</p>`;
  const actions = mine ? html`<p class="muted">This is your own flight: another Flight Operations reviewer decides it.</p>`
    : !decided ? html`<form method="post" action="/admin/pirep"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="status" value="accepted"><input type="hidden" name="back" value="pirep">
<label>Note to the pilot (optional, in their email and on the flight's page) <textarea name="note" maxlength="1000" rows="2"></textarea></label><button>Accept</button></form>
<form method="post" action="/admin/pirep"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="status" value="rejected"><input type="hidden" name="back" value="pirep">
<label>Reason (sent to the pilot) <textarea name="reason" required maxlength="300" rows="2"></textarea></label><button class="alt">Reject</button></form>`
    : p.status === 'accepted' ? html`<form method="post" action="/admin/pirep/change"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="status" value="rejected">
<label>Reason for rejecting it now <textarea name="note" required maxlength="1000" rows="2"></textarea></label><button class="alt">Change to rejected</button></form>${noEmail}`
    : p.reviewed_by === user.id && !alone ? html`<p class="muted">You rejected this flight, so another staff member decides an appeal.</p>`
    : html`<form method="post" action="/admin/pirep/change"><input type="hidden" name="id" value="${p.id}"><input type="hidden" name="status" value="accepted">
<label>Note to the pilot <textarea name="note" required maxlength="1000" rows="2" placeholder="Checked your VATSIM log: the flight is fine."></textarea></label><button>Change to accepted</button></form>${noEmail}`;
  return await adminPage(user, `PIREP #${p.id}`, html`<section class="card"><h3>PIREP #${p.id}: ${p.flight} ${p.dep} → ${p.arr}</h3><table><tbody>
${row('Pilot', html`<a href="/admin/user?id=${p.user_id}">${p.name}</a> (${pilotId({ id: p.user_id })})`)}
${row('Status', html`<span class="st-${p.status}">${p.status}</span>${p.reviewer ? ` · by ${p.reviewer}` : decided ? ' · by the review rules' : ''}`)}
${p.review_reasons ? row('Sent to review because', p.review_reasons) : ''}${p.reject_reason ? row('Rejection reason', p.reject_reason) : ''}
${row('Flight type', p.source === 'claim' ? html`Manual claim${p.proof ? html` (<a href="${p.proof}" rel="noopener nofollow" target="_blank">proof</a>)` : ''}` : p.source === 'jumpseat' ? 'Jumpseat' : 'ACARS')}
${row('Network', p.network)}${row('Aircraft', p.aircraft ?? '–')}${p.aircraft_title ? row('Aircraft in the sim', p.aircraft_title) : ''}
${row('Flight time', `${p.flight_time_min} min`)}${row('Fuel used', p.fuel_kg == null ? '–' : `${p.fuel_kg} kg`)}
${row('Landing', html`${p.landing_rate ?? '–'} fpm${telemetryLine(p) ? html` · ${telemetryLine(p)}` : ''}`)}${p.landed_nm == null ? '' : row('Touchdown', `${p.landed_nm} nm from ${p.arr}`)}
${row('Points', p.points ?? '–')}${p.score == null ? '' : row('Flight score', flightScore(p))}
${p.autoland ? row('Autoland', p.autoland_answer ? html`Pilot's reason: ${p.autoland_answer}` : 'Waiting for the pilot to explain') : ''}
${row('Filed', when(p.created))}
</tbody></table></section>
${flightLog(p) ? html`<section class="card">${flightLog(p)}</section>` : ''}
<section class="card"><h3>${decided ? 'Change the decision' : 'Decide'}</h3>${actions}</section>
<div id="comments">${commentThread(await pirepComments(p.id), { pirepId: p.id, action: '/admin/pirep/comment', staffView: true })}</div>
<p><a href="/admin">Back to the overview</a></p>`);
}

// Full admins: a nudge when filed flights have shown readings that look wrong (Admin > System checks).
const checksCard = async () => {
  const n = (await q('SELECT COUNT(*) n FROM system_checks').get()).n;
  return n ? html`<section class="card"><h3>System checks</h3><p>${n} issue${n === 1 ? '' : 's'} found in filed flights' data that may need a code change.
<a class="btn small" href="/admin/checks">See them</a></p></section>` : '';
};

export default {
  'GET /admin': async (req, res, user) => {
    const stats = await q(`SELECT
      (SELECT COUNT(*) FROM users) pilots,
      (SELECT COUNT(*) FROM pireps WHERE status = 'accepted' AND source <> 'jumpseat') flights,
      (SELECT COALESCE(SUM(flight_time_min), 0) FROM pireps WHERE status = 'accepted') mins,
      (SELECT COUNT(*) FROM bookings WHERE status = 'booked') booked,
      (SELECT COUNT(*) FROM pireps WHERE status = 'pending') pending`).get();
    const canReview = (await permsOf(user)).has('pireps');
    const others = canReview ? await otherReviewers(user.id) : [];
    const alone = canReview && (!others.length || isOwner(user)); // the only reviewer, or the owner: their own flights are in the queue too
    const pending = canReview
      ? await q(`SELECT p.*, u.name FROM pireps p JOIN users u ON u.id = p.user_id
           WHERE p.status = 'pending' AND (p.user_id != ? OR ?) ORDER BY p.id`).all(user.id, alone ? 1 : 0) // own flights go to another reviewer
      : null;
    // Reviewers can't decide their own flights (POST /admin/pirep): list them apart, so the "to review" count still adds up.
    const own = canReview && !alone ? await q("SELECT * FROM pireps WHERE status = 'pending' AND user_id = ? ORDER BY id").all(user.id) : [];

    const transfers = (await permsOf(user)).has('users') ? (await q("SELECT COUNT(*) n FROM transfers WHERE status = 'pending' AND user_id != ?").get(user.id)).n : 0;
    // Pilots' latest comments on their flights (the last 14 days), so they don't go unseen on decided flights.
    const comments = canReview ? await q(`SELECT c.pirep_id, c.body, c.created, u.name, p.flight FROM pirep_comments c JOIN pireps p ON p.id = c.pirep_id
      LEFT JOIN users u ON u.id = c.user_id WHERE c.staff = 0 AND c.created > ? ORDER BY c.id DESC LIMIT 10`).all(Date.now() - 14 * 86400e3) : [];
    return await adminPage(user, 'Overview', html`<div class="stats">
<div><b>${stats.pilots}</b>pilots</div><div><b>${stats.flights}</b>flights</div>
<div><b>${Math.round(stats.mins / 60)}</b>hours</div><div><b>${stats.booked}</b>open bookings</div>
<div><b>${stats.pending}</b>to review</div></div>
${user.admin ? html`${await releaseCard()}${await backupCard(req)}${await checksCard()}` : ''}
${transfers ? html`<section class="card"><h3>vAMSYS hours transfers waiting</h3><p>${transfers} pilot${transfers === 1 ? '' : 's'} asked for their vAMSYS hours and points.
<a class="btn small" href="/admin/transfers">Review transfers</a></p></section>` : ''}
${pending ? html`<section class="card"><h3>Flights and claims to review (${pending.length})</h3>
${alone ? html`<p class="muted">${others.length ? "You're the owner, so your own flights are listed here too: decide them if you need to."
  : "You're the only flight reviewer, so your own flights are listed here too. Once someone else joins Flight Operations, they review yours."}</p>` : ''}
${pending.length ? await reportTable(pending, true) : html`<p class="muted">Nothing to review${own.length ? ' from other pilots' : ''}.</p>`}</section>` : ''}
${own.length ? html`<section class="card"><h3>Your own flights waiting for review (${own.length})</h3>
<p class="muted">You can't review your own flights: another Flight Operations reviewer decides these.
Who can: ${others.map((o, i) => html`${i ? ', ' : ''}<a href="/admin/user?id=${o.id}">${o.name}</a> (${o.why})`)}.
If that's wrong, change it in <a href="/admin/staff">Staff structure</a> or on their pilot page; once nobody else can review, your own flights move into your queue.</p>
${await reportTable(own, false)}</section>` : ''}
${!pending && stats.pending ? html`<section class="card"><h3>Flights to review</h3>
<p>${stats.pending} flight${stats.pending === 1 ? ' is' : 's are'} waiting for review. Reviewing flights is for Flight Operations staff:
add yourself to a Flight Operations department in <a href="/admin/staff">Admin › Staff structure</a> to see and review them here.</p></section>` : ''}
${comments.length ? html`<section class="card"><h3>Latest comments from pilots</h3><ul class="list">${comments.map((c) => html`<li><div>
<a href="/admin/pirep?id=${c.pirep_id}#comments">PIREP #${c.pirep_id} ${c.flight}</a> · ${c.name ?? 'Pilot'} · <span class="muted">${when(c.created)}</span>
<p style="white-space:pre-wrap;margin:4px 0 0">${c.body}</p></div></li>`)}</ul></section>` : ''}
${pending ? html`<section class="card"><h3>Find a PIREP</h3>
<p>Open any flight to see everything about it, read and add comments, or change its decision (accepted to rejected, or back).</p>
<form method="get" action="/admin/pirep" class="row"><label>PIREP # <input name="id" required inputmode="numeric" pattern="[0-9]+" style="width:7em"></label><button>Open</button></form></section>` : ''}
${pending ? html`<section class="card"><h3>Appeals</h3>
<p>Pilots appeal a rejected flight with a <a href="${SUPPORT_URL}" target="_blank" rel="noopener">support ticket</a> quoting its PIREP number.
If the appeal is right, accept the flight here. No email is sent (answer them in the ticket): they see your note on the flight's page and on Discord.
Whoever rejected a flight can't overturn it: another staff member does.</p>
<form method="post" action="/admin/overturn" class="row"><label>PIREP # <input name="id" required inputmode="numeric" pattern="[0-9]+" style="width:7em"></label>
<label class="wide">Note to the pilot <input name="note" required maxlength="500" placeholder="Checked your VATSIM log: the flight is fine."></label>
<button>Accept instead</button></form></section>` : ''}`);
  },

  // The error log (see core/errors.js). A pilot reports "error code 7F3A2C": search for it here.
  // Full admins only: the details can show how the code works inside.
  'GET /admin/errors': async (req, res, user, f) => {
    if (!user.admin) throw new HttpError(403, 'Full admins only');
    const code = String(f.code || '').trim().toUpperCase();
    const rows = await q(`SELECT e.*, u.name FROM errors e LEFT JOIN users u ON u.id = e.user_id
                    ${code ? 'WHERE e.code = ?' : ''} ORDER BY e.id DESC LIMIT 200`).all(...(code ? [code] : []));
    return await adminPage(user, 'Errors', html`<form method="get" action="/admin/errors" class="row">
<label>Error code <input name="code" value="${code}" placeholder="7F3A2C" maxlength="6"></label><button>Find</button>
${code ? html`<a href="/admin/errors">Show all</a>` : ''}</form>
<section class="card"><p class="muted">Unexpected errors from the last 30 days, newest first. Pilots and staff see the code;
the details are only here. Wrong passwords, missing pages and bad form input are not errors and aren't listed.</p>
${rows.length ? html`<ul class="list">${rows.map((e) => html`<li><div><b>${e.code}</b> · ${when(e.at)} · <code>${e.where_}</code>
· ${e.user_id ? html`<a href="/admin/user?id=${e.user_id}">${e.name ?? `pilot ${e.user_id} (deleted)`}</a>` : 'not logged in'}
<p>${e.message}</p>${e.stack ? html`<details><summary>Technical details</summary><pre class="scroll" role="region" tabindex="0" aria-label="Technical details"><code>${e.stack}</code></pre></details>` : ''}</div></li>`)}</ul>`
    : html`<p>${code ? 'No error with that code.' : 'No errors. 🎉'}</p>`}</section>`);
  },

  // Issues found in filed flights' data (core/checks.js): what the app or site may be misreading, by simulator and aircraft.
  'GET /admin/checks': async (req, res, user) => {
    if (!user.admin) throw new HttpError(403, 'Full admins only');
    const rows = await q('SELECT * FROM system_checks ORDER BY last_at DESC LIMIT 500').all();
    return await adminPage(user, 'System checks', html`<section class="card"><p class="muted">Each flight filed with ${VA_NAME} ACARS is checked for readings that
look wrong or disagree with each other, for example a gear-up landing while the flight log had the gear down, or a simulator that never reports its
lights. These are about the app and the site, not the pilot: the flight itself isn't changed. Issues that depend on the simulator or aircraft are listed
per simulator and aircraft, since they report things differently. Dismiss an issue once the code is fixed; it comes back if it happens again.</p>
${rows.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="System checks"><table><thead><tr><th>Issue</th><th>Simulator</th><th>Aircraft</th>
<th>Flights</th><th>First seen</th><th>Last seen</th><th>Example</th><th></th></tr></thead><tbody>
${rows.map((c) => html`<tr><td>${c.message}</td><td>${c.sim ?? '–'}</td><td>${c.aircraft ?? '–'}</td><td>${c.count}</td><td>${when(c.first_at)}</td>
<td>${when(c.last_at)}</td><td>${c.pirep_id ? `PIREP #${c.pirep_id}` : '–'}</td><td>${postButton('/admin/checks/dismiss', { id: c.id }, 'Dismiss', 'small alt')}</td></tr>`)}
</tbody></table></div>` : html`<p>No issues found. 🎉</p>`}</section>`);
  },

  'POST /admin/checks/dismiss': async (req, res, user, f) => {
    if (!user.admin) throw new HttpError(403, 'Full admins only');
    await q('DELETE FROM system_checks WHERE id = ?').run(toId(f.id) ?? 0);
    redirect(res, '/admin/checks');
  },

  'GET /admin/backup': async (req, res, user) => {
    if (!user.admin) throw new HttpError(403, 'Full admins only');
    if (!await isUnlocked(req)) bad('Open account settings and enter your password first.');
    const path = join(tmpdir(), `vqfa-download-${randomToken()}.sql`);
    try {
      await copyDatabase(path);
      await setSetting('backup_downloaded', Date.now()); // before the answer goes out: the next page load must already show it
      send(res, 200, readFileSync(path), 'application/sql; charset=utf-8', {
        'content-disposition': `attachment; filename="${VA_SLUG}-${new Date().toISOString().slice(0, 10)}.sql"`,
        'cache-control': 'no-store',
      });
    } finally { rmSync(path, { force: true }); }
  },

  // Publish the newest ACARS release from GitHub (core/acars-pull.js). Full admins only, like announcing it.
  // Runs in the background: the download can take longer than the web gateway waits (a 502 page). The page goes back at once;
  // a failure is logged (Admin > Errors) with a code. One pull at a time.
  'POST /admin/acars-from-github': async (req, res, user) => {
    if (!user.admin) throw new HttpError(403, 'Full admins only');
    if (!pulling) {
      pulling = true;
      pullFromGitHub()
        .then(async (r) => await setSetting('acars_pull', JSON.stringify({ at: Date.now(), ok: true, version: r.version, unchanged: !!r.unchanged })))
        .catch(async (e) => { logError(e, 'Update from GitHub', user.id); await setSetting('acars_pull', JSON.stringify({ at: Date.now(), ok: false })).catch(() => {}); })
        .finally(() => { pulling = false; });
    }
    redirect(res, '/admin');
  },

  // Accept a flight that was rejected, after an appeal ticket. Not by the pilot, nor by whoever rejected it.
  'POST /admin/announce-acars': async (req, res, user) => {
    if (!user.admin) throw new HttpError(403, 'Full admins only');
    if (!DISCORD.membersWebhook) bad('Set DISCORD_MEMBERS_WEBHOOK first.');
    const version = acarsVersion() ?? bad('No ACARS version is published on this server yet.');
    // Claimed first, so a double-click can't post twice; released again if Discord refuses, so it can be retried.
    if (!(await q('INSERT IGNORE INTO announced (version, at, `by`) VALUES (?, ?, ?)').run(version, Date.now(), user.id)).changes) bad(`${version} was already announced.`);
    try { await postWebhook(DISCORD.membersWebhook, acarsRelease(version)); } catch (e) {
      await q('DELETE FROM announced WHERE version = ?').run(version);
      throw e;
    }
    redirect(res, '/admin');
  },

  // An appeal by PIREP number (the overview's Appeals box): accepted instead, with a note. No email (see changeDecision).
  'POST /admin/overturn': async (req, res, user, f) => {
    await need(user, 'pireps');
    await changeDecision(user, toId(f.id) ?? 0, 'accepted', commentText(f.note, 'the pilot a note'));
    redirect(res, '/admin');
  },

  'GET /admin/pirep': async (req, res, user, f) => {
    await need(user, 'pireps');
    return await pirepPage(user, toId(f.id) ?? 0);
  },

  // A decided flight changed either way, from its page. No email (see changeDecision).
  'POST /admin/pirep/change': async (req, res, user, f) => {
    await need(user, 'pireps');
    if (!['accepted', 'rejected'].includes(f.status)) bad('Bad status');
    await changeDecision(user, toId(f.id) ?? 0, f.status, commentText(f.note, f.status === 'rejected' ? 'a reason for the rejection' : 'the pilot a note'));
    redirect(res, `/admin/pirep?id=${toId(f.id)}`);
  },

  // Staff comment on a flight; the pilot sees it on their flight's page, as "vQFA staff".
  'POST /admin/pirep/comment': async (req, res, user, f) => {
    await need(user, 'pireps');
    const p = found(await q('SELECT id, user_id FROM pireps WHERE id = ?').get(toId(f.id) ?? 0), 'No such PIREP.');
    await addComment(p.id, user.id, p.user_id !== user.id, commentText(f.body));
    redirect(res, `/admin/pirep?id=${p.id}#comments`);
  },

  'POST /admin/pirep': async (req, res, user, f) => {
    await need(user, 'pireps');
    if (!['accepted', 'rejected'].includes(f.status)) bad('Bad status');
    const reason = f.status === 'rejected' ? String(f.reason || '').trim().slice(0, 300) || bad('Give the pilot a reason for the rejection.') : null;
    const note = f.status === 'accepted' && String(f.note ?? '').trim() ? commentText(f.note) : null; // optional with an accept
    const alone = await mayDecideOwn(user);
    if (!(await q("UPDATE pireps SET status = ?, reject_reason = ?, reviewed_by = ? WHERE id = ? AND status = 'pending' AND (user_id != ? OR ?)")
      .run(f.status, reason, user.id, toId(f.id), user.id, alone ? 1 : 0)).changes) {
      bad("This PIREP is no longer pending, or you can't review your own flights.");
    }
    if (reason || note) await addComment(toId(f.id), user.id, true, reason ?? note, f.status); // shown on the flight's page
    if (reason) await tellPilot(toId(f.id), (p) => flightRejected(p, reason), 'rejected flight DM');
    await pirepDecided(toId(f.id), { note }); // the outcome by email, with the note
    await syncRank((await q('SELECT user_id FROM pireps WHERE id = ?').get(toId(f.id))).user_id); // a reject can also undo a promotion
    redirect(res, f.back === 'pirep' ? `/admin/pirep?id=${toId(f.id)}` : '/admin');
  },
};
