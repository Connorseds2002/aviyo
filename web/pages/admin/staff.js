// Admin > Staff structure (full admins, CEO, DCEO): departments and staff positions, and who holds each.
// Admin > Settings (CEO and DCEO only): inactivity reminder emails, where pilots may jumpseat, and staff's Discord nicknames.
// /staff: the staff hierarchy, for logged-in members.
import { VA_NAME } from '../../../core/brand.js';
import { PREFIX, DISCORD } from '../../../core/config.js';
import { q } from '../../../core/db.js';
import { html, redirect, bad, num, toId, sqlSafe, HttpError } from '../../../core/lib.js';
import { layout, postButton } from '../../views.js';
import { pilotId } from '../../../core/data.js';
import { isExec, isOwner, hierarchy } from '../../../core/staff.js';
import { inactivitySettings, setting, setSetting, inactivePilots } from '../../../core/notify.js';
import { adminPage } from './sections.js';
import { syncPilot, removeStaffRole } from '../../../core/external.js';
import { logError } from '../../../core/errors.js';

const canManage = async (user) => !!user.admin || await isExec(user);
const needManage = async (user) => { if (!await canManage(user)) throw new HttpError(403, 'Only full admins, the CEO and the DCEO change the staff structure.'); };
const needExec = async (user) => { if (!await isExec(user)) throw new HttpError(403, 'Only the CEO and DCEO change these settings.'); };

const ROLES = { '': 'None', ceo: 'CEO (changes settings)', dceo: 'DCEO (changes settings)' };
const discordId = (v) => {
  const s = String(v ?? '').trim();
  if (s && !/^\d{5,25}$/.test(s)) bad('Discord role IDs are digits only (right-click the role > Copy ID).');
  return s || null;
};
// "QFA0007", "7" or blank (vacant) -> a pilot's id or null.
async function holderId(v) {
  const s = String(v ?? '').trim().toUpperCase();
  if (!s) return null;
  const m = new RegExp(`^(?:${PREFIX})?0*(\\d{1,9})$`).exec(s) ?? bad(`Enter a pilot ID like ${PREFIX}0007, or leave it blank for vacant.`);
  return (await q('SELECT id FROM users WHERE id = ?').get(Number(m[1])))?.id ?? bad(`No pilot ${s}.`);
}

// Who may change a staff position (old: the position as it is, or null for a new one; next: { role, holder, level }, or null to delete).
// The owner (account 1) may change anything. Everyone else: never the CEO or DCEO roles, never a position they hold or one that makes
// them its holder, and only positions below their own highest one (a bigger level number), before and after the change.
async function mayChangePosition(user, old, next) {
  if (isOwner(user)) return;
  const touchesRole = next ? (next.role || old?.role) && (next.role !== (old?.role ?? null) || next.holder !== (old?.user_id ?? null)) : !!old?.role;
  if (touchesRole) bad('Only the owner can change the CEO and DCEO roles.');
  if (old?.user_id === user.id || next?.holder === user.id) bad("You can't change your own position: someone above you does.");
  const mine = (await q('SELECT MIN(level) l FROM staff_positions WHERE user_id = ?').get(user.id)).l;
  if (mine == null || (old && old.level <= mine) || (next && next.level <= mine)) bad('You can only change positions below your own.');
}

// The hierarchy table, also on /staff. `admin`: with edit buttons.
const hierarchyTable = (rows, admin = false) => (rows.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="Staff hierarchy"><table>
<thead><tr><th>Level</th><th>Position</th><th>Department</th><th>Held by</th>${admin ? html`<th></th>` : ''}</tr></thead><tbody>
${rows.map((p) => html`<tr><td>${p.level}</td><td><b>${p.title}</b>${p.role ? html` <small class="muted">(${p.role.toUpperCase()})</small>` : ''}${admin && p.discord_role_id ? html`<br><small class="muted">Discord role ${p.discord_role_id}</small>` : ''}</td>
<td>${p.department ?? '–'}</td><td>${p.holder_id ? html`${p.holder} <span class="muted">${pilotId({ id: p.holder_id })}</span>` : html`<span class="muted">Vacant</span>`}</td>
${admin ? html`<td><a class="btn small alt" href="/admin/staff?edit=${p.id}#position">Edit</a>
${postButton('/admin/staff/position/delete', { id: p.id }, 'Delete', 'small alt', 'Delete this position?')}</td>` : ''}</tr>`)}
</tbody></table></div>` : html`<p class="muted">No staff positions yet.</p>`);

export default {
  'GET /staff': async (req, res, user) => {
    const rows = await hierarchy();
    const depts = await q('SELECT * FROM departments ORDER BY sort, name').all();
    return await layout('Staff', user, html`<h1>Our staff</h1>
<section class="card"><h2>Staff hierarchy</h2><p class="muted">Who runs ${VA_NAME}, from the top. Questions for a department? Open a support ticket.</p>
${hierarchyTable(rows)}</section>
${depts.map((d) => { const inDept = rows.filter((p) => p.department_id === d.id); return inDept.length ? html`<section class="card"><h3>${d.name}</h3>
<ul class="list">${inDept.map((p) => html`<li>${p.title}: ${p.holder_id ? p.holder : html`<span class="muted">Vacant</span>`}</li>`)}</ul></section>` : ''; })}`);
  },

  'GET /admin/staff': async (req, res, user, f) => {
    await needManage(user);
    const depts = await q('SELECT * FROM departments ORDER BY sort, name').all();
    const editing = f.edit ? await q('SELECT * FROM staff_positions WHERE id = ?').get(toId(f.edit)) : null;
    const editDept = f.dept ? await q('SELECT * FROM departments WHERE id = ?').get(toId(f.dept)) : null;
    return await adminPage(user, 'Staff structure', html`<section class="card"><h3>Staff hierarchy</h3>
<p>Members see this on the <a href="/staff">Staff</a> page. Level 1 is the top. The CEO and DCEO change Admin › Settings.</p>
${hierarchyTable(await hierarchy(), true)}</section>
<section class="card" id="position"><h3>${editing ? 'Edit position' : 'Add a position'}</h3>
<form method="post" action="/admin/staff/position" class="row">
${editing ? html`<input type="hidden" name="id" value="${editing.id}">` : ''}
<label class="wide">Title <input name="title" required maxlength="80" value="${editing?.title ?? ''}" placeholder="Chief Pilot"></label>
<label>Department <select name="department_id"><option value="">None</option>
${depts.map((d) => html`<option value="${d.id}"${editing?.department_id === d.id ? html` selected` : ''}>${d.name}</option>`)}</select></label>
<label>Level <input name="level" type="number" min="1" max="20" required value="${editing?.level ?? 5}" style="width:5em"></label>
<label>Held by (pilot ID) <input name="holder" maxlength="12" placeholder="${PREFIX}0007" value="${editing?.user_id ? pilotId({ id: editing.user_id }) : ''}"></label>
<label>Discord role ID (optional) <input name="discord_role_id" inputmode="numeric" maxlength="25" value="${editing?.discord_role_id ?? ''}"></label>
<label>Special role <select name="role">${Object.entries(ROLES).map(([k, v]) => html`<option value="${k}"${(editing?.role ?? '') === k ? html` selected` : ''}>${v}</option>`)}</select></label>
<button>${editing ? 'Save' : 'Add'}</button>${editing ? html` <a href="/admin/staff">Cancel</a>` : ''}</form></section>
<section class="card" id="departments"><h3>Departments</h3>
<p>Staff are in a department if they hold one of its positions. With the Discord bot set up, a position's and a department's Discord roles are given to the position holders and taken away when they leave: roles follow the website and never make anyone staff by themselves.
<b>Flight Operations</b> departments review flights and claims and manage the review rules; nobody else can see those.</p>
<div class="scroll" role="region" tabindex="0" aria-label="Departments"><table><thead><tr><th>Name</th><th>Flight Operations</th><th>Discord role</th><th>Order</th><th></th></tr></thead><tbody>
${depts.map((d) => html`<tr><td>${d.name}</td><td>${d.flight_ops ? 'Yes' : '–'}</td><td>${d.discord_role_id ?? '–'}</td><td>${d.sort}</td>
<td><a class="btn small alt" href="/admin/staff?dept=${d.id}#departments">Edit</a>
${postButton('/admin/staff/department/delete', { id: d.id }, 'Delete', 'small alt', 'Delete this department? Its positions stay, without a department.')}</td></tr>`)}
</tbody></table></div>
<h4>${editDept ? `Edit ${editDept.name}` : 'Add a department'}</h4>
<form method="post" action="/admin/staff/department" class="row">
${editDept ? html`<input type="hidden" name="id" value="${editDept.id}">` : ''}
<label>Name <input name="name" required maxlength="60" value="${editDept?.name ?? ''}" placeholder="Human Resources"></label>
<label>Discord role ID (optional) <input name="discord_role_id" inputmode="numeric" maxlength="25" value="${editDept?.discord_role_id ?? ''}"></label>
<label>Order <input name="sort" type="number" min="0" max="999" value="${editDept?.sort ?? depts.length}" style="width:5em"></label>
<label class="check"><input type="checkbox" name="flight_ops" value="1"${editDept?.flight_ops ? html` checked` : ''}> Flight Operations (reviews flights)</label>
<button>${editDept ? 'Save' : 'Add'}</button>${editDept ? html` <a href="/admin/staff">Cancel</a>` : ''}</form></section>`);
  },

  'POST /admin/staff/position': async (req, res, user, f) => {
    await needManage(user);
    const title = String(f.title || '').trim().slice(0, 80) || bad('Give the position a title.');
    const level = num(f.level, 1, 20) ?? bad('Level must be 1 to 20 (1 is the top).');
    const dept = f.department_id ? ((await q('SELECT id FROM departments WHERE id = ?').get(toId(f.department_id)))?.id ?? bad('No such department.')) : null;
    const role = ['ceo', 'dceo'].includes(f.role) ? f.role : null;
    const holder = await holderId(f.holder), id = f.id ? toId(f.id) : null;
    const old = id ? await q('SELECT * FROM staff_positions WHERE id = ?').get(id) ?? bad('No such position.') : null;
    const discordRole = discordId(f.discord_role_id);
    // The bot gives this role (and takes it from everyone else): owner only, so nobody hands out or strips a Discord role they choose.
    if (!isOwner(user) && discordRole !== (old?.discord_role_id ?? null)) bad('Only the owner sets a position\'s Discord role.');
    // The bot gives this role to whoever holds the position: not the Pilot role (every pilot has it) or a rank's role (the rank sync takes it away).
    if (discordRole && (discordRole === DISCORD.pilotRoleId || await q('SELECT 1 FROM ranks WHERE discord_role_id = ?').get(discordRole))) {
      bad('That Discord role is the Pilot role or a rank\'s role. Use a role only for staff.');
    }
    await mayChangePosition(user, old, { role, holder, level });
    if (role && await q('SELECT 1 FROM staff_positions WHERE role = ? AND id != ?').get(role, id ?? 0)) bad(`Another position already has the ${role.toUpperCase()} role.`);
    if (id) await q('UPDATE staff_positions SET title = ?, department_id = ?, level = ?, role = ?, user_id = ?, discord_role_id = ? WHERE id = ?').run(title, dept, level, role, holder, discordRole, id);
    else await q('INSERT INTO staff_positions (title, department_id, level, role, user_id, discord_role_id) VALUES (?, ?, ?, ?, ?, ?)').run(title, dept, level, role, holder, discordRole);
    if (old?.discord_role_id && old.discord_role_id !== discordRole) removeStaffRole(old.discord_role_id).catch(async (e) => await logError(e, 'Discord position role removal'));
    for (const u of new Set([old?.user_id, holder].filter(Boolean))) await syncPilot(u); // Discord department roles follow
    redirect(res, '/admin/staff');
  },

  'POST /admin/staff/position/delete': async (req, res, user, f) => {
    await needManage(user);
    const p = await q('SELECT * FROM staff_positions WHERE id = ?').get(toId(f.id)) ?? bad('No such position.');
    await mayChangePosition(user, p, null);
    await q('DELETE FROM staff_positions WHERE id = ?').run(p.id);
    if (p.discord_role_id) removeStaffRole(p.discord_role_id).catch(async (e) => await logError(e, 'Discord position role removal'));
    if (p.user_id) await syncPilot(p.user_id); // takes the department's Discord role away
    redirect(res, '/admin/staff');
  },

  // Departments decide Flight Operations (flight review) and carry Discord roles the bot hands out: owner only.
  'POST /admin/staff/department': async (req, res, user, f) => {
    await needManage(user);
    if (!isOwner(user)) bad('Only the owner changes departments.');
    const name = String(f.name || '').trim().slice(0, 60) || bad('Give the department a name.');
    const role = discordId(f.discord_role_id);
    // The bot gives this role to the department's position holders: not the Pilot role (every pilot has it) or a rank's role (the rank
    // sync takes it off pilots at other ranks). (Admin > Ranks refuses the same mixup from its side.)
    if (role && (role === DISCORD.pilotRoleId || await q('SELECT 1 FROM ranks WHERE discord_role_id = ?').get(role))) {
      bad('That Discord role is the Pilot role or a rank\'s role. Use a role only for this department.');
    }
    const row = [name, f.flight_ops ? 1 : 0, role, num(f.sort, 0, 999) ?? 0];
    const old = f.id ? await q('SELECT discord_role_id FROM departments WHERE id = ?').get(toId(f.id)) : null;
    await sqlSafe(async () => (f.id ? await q('UPDATE departments SET name = ?, flight_ops = ?, discord_role_id = ?, sort = ? WHERE id = ?').run(...row, toId(f.id))
      : await q('INSERT INTO departments (name, flight_ops, discord_role_id, sort) VALUES (?, ?, ?, ?)').run(...row)), 'A department with that name already exists.');
    if (old?.discord_role_id && old.discord_role_id !== role) removeStaffRole(old.discord_role_id).catch(async (e) => await logError(e, 'Discord department role removal'));
    if (f.id) for (const p of await q('SELECT DISTINCT user_id FROM staff_positions WHERE department_id = ? AND user_id IS NOT NULL').all(toId(f.id))) await syncPilot(p.user_id);
    redirect(res, '/admin/staff');
  },

  'POST /admin/staff/department/delete': async (req, res, user, f) => {
    await needManage(user);
    if (!isOwner(user)) bad('Only the owner changes departments.');
    const d = await q('SELECT discord_role_id FROM departments WHERE id = ?').get(toId(f.id));
    await q('DELETE FROM departments WHERE id = ?').run(toId(f.id));
    if (d?.discord_role_id) removeStaffRole(d.discord_role_id).catch(async (e) => await logError(e, 'Discord department role removal'));
    redirect(res, '/admin/staff');
  },

  'GET /admin/settings': async (req, res, user) => {
    await needExec(user);
    const s = await inactivitySettings();
    const waiting = s.enabled ? (await inactivePilots(s.days, Date.now(), 1000)).length : null;
    const anywhere = await setting('jumpseat_anywhere', '0') === '1';
    const staffNicks = await setting('staff_nicknames', '0') === '1';
    return await adminPage(user, 'Settings', html`<section class="card"><h3>Inactivity reminder emails</h3>
<p>Pilots who haven't filed a flight for this many days get a friendly "we miss you" email, once per quiet spell (flying again
resets it). Pilots who never flew count from when they joined. Suspended pilots and unconfirmed emails are skipped. Checked every hour.</p>
${waiting !== null ? html`<p class="muted">${waiting >= 1000 ? '1,000 or more' : waiting} pilot${waiting === 1 ? ' is' : 's are'} due a reminder now.
Up to 50 are emailed each hour${waiting > 50 ? ', so the rest follow over the next hours' : ''}.</p>` : ''}
<form method="post" action="/admin/settings" class="row">
<label class="check"><input type="checkbox" name="inactivity_enabled" value="1"${s.enabled ? html` checked` : ''}> Send inactivity emails</label>
<label>Inactive after (days) <input name="inactivity_days" type="number" min="7" max="365" required value="${s.days}" style="width:6em"></label>
<h3 style="flex-basis:100%">Jumpseats</h3>
<fieldset style="flex-basis:100%"><legend>Pilots may jumpseat to</legend>
<label class="check"><input type="radio" name="jumpseat" value="bases"${anywhere ? '' : html` checked`}> Our bases only (hub airports in Admin › Airports)</label>
<label class="check"><input type="radio" name="jumpseat" value="anywhere"${anywhere ? html` checked` : ''}> Any airport on the timetable</label></fieldset>
<h3 style="flex-basis:100%">Discord nicknames</h3>
<fieldset style="flex-basis:100%"><legend>Nicknames the bot gives in our Discord server</legend>
<label class="check"><input type="radio" name="nicknames" value="pilot"${staffNicks ? '' : html` checked`}> Everyone: name and pilot ID, e.g. "Alex Taylor - ${PREFIX}0001"</label>
<label class="check"><input type="radio" name="nicknames" value="staff"${staffNicks ? html` checked` : ''}> Staff: first name and staff position, e.g. "Alex - CEO" (pilots keep their name and pilot ID)</label>
<small class="hint">Staff use their highest position in Staff structure, with the short form in brackets if the title has one. Discord never lets a bot change the server owner's nickname.</small></fieldset>
<button>Save settings</button></form>
<p class="muted">Only the CEO and DCEO (Admin › Staff structure) can see and change this page.</p></section>`);
  },

  'POST /admin/settings': async (req, res, user, f) => {
    await needExec(user);
    const days = num(f.inactivity_days, 7, 365) ?? bad('Inactive after must be 7 to 365 days.');
    await setSetting('inactivity_days', Math.round(days));
    await setSetting('inactivity_enabled', f.inactivity_enabled ? 1 : 0);
    await setSetting('jumpseat_anywhere', f.jumpseat === 'anywhere' ? 1 : 0);
    const staffNicks = f.nicknames === 'staff' ? '1' : '0';
    if (await setting('staff_nicknames', '0') !== staffNicks) {
      await setSetting('staff_nicknames', staffNicks);
      // Staff's nicknames change now: everyone who holds a position (pilots keep theirs, so nobody else needs a Discord call).
      for (const p of await q('SELECT DISTINCT user_id FROM staff_positions WHERE user_id IS NOT NULL').all()) await syncPilot(p.user_id);
    }
    redirect(res, '/admin/settings');
  },
};
