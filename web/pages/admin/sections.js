// What the staff admin panel manages, and the admin page frame with its section menu.
// To add a simple section (a table staff can add / edit / delete rows in), add an entry to TABLES.
import { VA_NAME } from '../../../core/brand.js';
import { PREFIX, DISCORD } from '../../../core/config.js';
import { byFlight } from '../../../core/natural.js';
import { q } from '../../../core/db.js';
import { html, bad, icao, httpUrl, when, num } from '../../../core/lib.js';
import { permsOf } from '../../../core/auth.js';
import { isExec, isOwner } from '../../../core/staff.js';
import { firCentre } from '../../../core/fir.js';
import { clearRankCache } from '../../../core/data.js';
import { removeRankRole } from '../../../core/external.js';
import { logError } from '../../../core/errors.js';
import { layout } from '../../views.js';

// Field checkers: each takes the submitted text and returns the value to store (or rejects it).
const check = {
  airport: (required = true) => (v) => {
    if (!required && !String(v ?? '').trim()) return null;
    return icao(v) ?? bad('Airport codes must be 4-letter ICAO, e.g. YSSY');
  },
  // One or more aircraft types on a route, e.g. "B738, A330": stored as a comma list, up to 5.
  aircraftList: (v) => {
    const list = String(v ?? '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (!list.length || list.length > 5 || !list.every((c) => /^[A-Z0-9]{2,4}$/.test(c))) bad('Aircraft types are 2–4 letters or digits each, e.g. B738, or several like B738, A330 (up to 5)');
    return [...new Set(list)].join(',');
  },
  code: (max) => (v) => {
    const s = String(v ?? '').trim().toUpperCase();
    return new RegExp(`^[A-Z0-9-]{2,${max}}$`).test(s) ? s : bad(`Codes are 2–${max} letters or digits`);
  },
  text: (max, required = true) => (v) => String(v ?? '').trim().slice(0, max) || (required ? bad('Fill in all required fields') : null),
  link: httpUrl,
  utcTime: (v) => {
    const t = Date.parse(`${v}Z`);
    return Number.isFinite(t) ? t : bad('Enter a valid date and time');
  },
  yesNo: (v) => (v ? 1 : 0),
  number: (min, max) => (v) => num(v, min, max) ?? bad(`Enter a number from ${min} to ${max}`),
  hhmm: (v) => {
    const s = String(v ?? '').trim();
    if (!s) return null;
    const m = /^(\d{1,2}):?(\d{2})$/.exec(s);
    return m && +m[1] < 24 && +m[2] < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : bad('Times are UTC HH:MM, e.g. 09:30');
  },
  icaoList: (v) => {
    const list = String(v ?? '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (list.length > 6 || !list.every((c) => /^[A-Z]{4}$/.test(c))) bad('Alternates are up to 6 ICAO codes, e.g. YMML, YSCB');
    return list.join(',') || null;
  },
  oneOf: (values) => (v) => (values.includes(v) ? v : values[0]),
  optional: (checker, blank) => (v) => (String(v ?? '').trim() ? checker(v) : blank),
  discordId: (v) => (/^\d{5,25}$/.test(String(v).trim()) ? String(v).trim() : bad('Discord IDs are digits only (right-click > Copy ID)')),
  legs: (v) => {
    const legs = String(v ?? '').toUpperCase().split(/[\s,]+/).filter(Boolean);
    const ok = legs.length && legs.length <= 100 && legs.every((l) => /^[A-Z]{4}-[A-Z]{4}$/.test(l));
    return ok ? legs.join(',') : bad('Write legs like YSSY-YMML, one per line');
  },
};
export const checkText = check.text;

// A form field. Options: ph (placeholder), input (textarea | checkbox | datetime-local), list (datalist id),
// show (how to display the stored value in the table), edit (how to put it back in the form).
const field = (name, label, checker, options = {}) => ({ name, label, check: checker, ...options });
const short = (v) => (v ? (v.length > 60 ? `${v.slice(0, 60)}…` : v) : '–');

// key = URL (/admin/<key>), perm = permission needed, toggle = has an active column (Hide / Show button).
export const TABLES = {
  routes: {
    perm: 'routes', title: 'Routes', table: 'routes', order: 'flight', sort: byFlight, toggle: true,
    fields: [
      field('flight', 'Flight number', check.code(10), { ph: `${PREFIX}1`, req: true, group: 'Route information', hint: `For example ${PREFIX}1. Letters, digits and dashes.` }),
      field('dep', 'Departure (ICAO)', check.airport(), { ph: 'YSSY', req: true, group: 'Route information', hint: 'For example YSSY.' }),
      field('arr', 'Arrival (ICAO)', check.airport(), { ph: 'YMML', req: true, group: 'Route information', hint: 'For example YMML.' }),
      field('aircraft', 'Aircraft types', check.aircraftList, { ph: 'B738, A330', list: 'types', req: true, group: 'Flight details', hint: 'One or more types from the fleet, separated by commas (up to 5).' }),
      field('flight_level', 'Flight level', check.optional(check.number(10, 510), null), { ph: '350', group: 'Flight details', hint: 'Planned cruise level, e.g. 350. Optional.', show: (v) => (v ? `FL${v}` : '–') }),
      field('cost_index', 'Cost index', check.optional(check.number(0, 999), null), { ph: '35', group: 'Flight details', hint: 'Optional. Passed to SimBrief.' }),
      field('alternate', 'Alternate (ICAO)', check.airport(false), { ph: 'YSCB', group: 'Flight details', hint: 'Optional. Passed to SimBrief.' }),
      field('dep_time', 'Departure time (UTC)', check.hhmm, { ph: '09:30', group: 'Schedule', hint: 'Optional, HH:MM.' }),
      field('arr_time', 'Arrival time (UTC)', check.hhmm, { ph: '11:05', group: 'Schedule', hint: 'Optional, HH:MM.' }),
      field('pax_load', 'Passenger load factor (%)', check.optional(check.number(0, 100), null), { ph: '85', group: 'Load', hint: 'Optional. Typical load, 0-100.' }),
      field('remarks', 'Remarks', check.text(500, false), { input: 'textarea', group: 'Notes', hint: 'Shown to pilots with the route.', show: short }),
    ],
    // Suggest the fleet's aircraft types in the "Aircraft type" box.
    extra: async () => html`<datalist id="types">${(await q('SELECT DISTINCT type FROM aircraft WHERE active = 1').all())
      .map((a) => html`<option value="${a.type}">`)}</datalist>`,
    // Several routes at once, e.g. every departure into one arrival: one route per line (see bulk in tables.js).
    bulk: {
      hint: 'Several routes, one per line: flight, from, to, then the aircraft types (one or more). Separate the parts with spaces or commas.',
      ph: `${PREFIX}1 YSSY YPAD B738 A330`, split: /[\s,]+/, rest: 'aircraft', only: ['flight', 'dep', 'arr', 'aircraft'], format: `write FLIGHT FROM TO AIRCRAFT, e.g. ${PREFIX}1 YSSY YPAD B738 A330`,
    },
  },
  fleet: {
    perm: 'fleet', title: 'Fleet', table: 'aircraft', order: 'type, reg', toggle: true,
    fields: [
      field('type', 'Type', check.code(4), { ph: 'B738', req: true, group: 'General', hint: 'ICAO type code, e.g. B738.' }),
      field('reg', 'Registration', check.code(8), { ph: 'VH-VXA', req: true, group: 'General', hint: 'Aircraft registration code.' }),
      field('name', 'Name', check.text(60, false), { group: 'General', hint: 'Name of the aircraft (optional).' }),
      field('selcal', 'SELCAL', check.optional(check.code(5), null), { ph: 'AB-CD', group: 'General', hint: 'Optional.' }),
      field('fin', 'Fin number', check.text(10, false), { group: 'General', hint: 'Optional.' }),
      field('simbrief', 'SimBrief profile', check.text(200, false), { group: 'SimBrief', hint: 'A link to the SimBrief airframe, or its ID (optional).' }),
      field('remarks', 'Internal remarks', check.text(500, false), { input: 'textarea', group: 'Notes', hint: 'Staff only, not shown to pilots.', show: short }),
    ],
    // Several aircraft of one type: the type is typed once above the lines, each line is a registration (and optional name).
    bulk: {
      hint: 'Several aircraft of one type, one per line: registration, name (name optional).',
      ph: 'VH-VXA, Ruby', split: /\s*,\s*/, format: 'write REGISTRATION, NAME, e.g. VH-VXA, Ruby',
      unique: 'reg', only: ['reg', 'name'], shared: 'type', sharedLabel: 'Type for all of these', sharedPh: 'B738',
    },
  },
  airports: {
    perm: 'airports', title: 'Airports', table: 'airports', order: 'hub DESC, icao',
    fields: [
      field('icao', 'ICAO', check.airport(), { ph: 'YSSY', req: true, group: 'General', hint: 'ICAO code of the airport.' }),
      field('name', 'Name', check.text(80), { ph: 'Sydney', req: true, group: 'General', hint: 'Name of the airport as pilots will see it.' }),
      field('country', 'Country', check.text(40, false), { group: 'General' }),
      field('hub', 'Hub', check.yesNo, { input: 'checkbox', show: (v) => (v ? 'Hub' : ''), group: 'General', hint: `Mark as a ${VA_NAME} hub.` }),
      field('alternates', 'Preferred alternates', check.icaoList, { ph: 'YSCB, YMML', group: 'Alternate management', hint: 'Up to 6 ICAO codes. Shown on the airport page.' }),
    ],
    // Several airports at once: one per line, the name may have spaces so the parts are split on commas.
    bulk: {
      hint: 'Several airports, one per line: ICAO, name, country (country optional).',
      ph: 'YSSY, Sydney, Australia', split: /\s*,\s*/, format: 'write ICAO, NAME, COUNTRY, e.g. YSSY, Sydney, Australia',
      unique: 'icao', only: ['icao', 'name', 'country'], checkbox: 'hub', checkboxLabel: 'Mark all of these as hubs',
    },
  },
  tours: {
    perm: 'tours', title: 'Tours', table: 'tours', order: 'name', toggle: true,
    fields: [
      field('name', 'Name', check.text(80)),
      field('legs', 'Legs, one per line', check.legs, {
        input: 'textarea', ph: 'YSSY-YMML\nYMML-YPAD',
        show: (v) => v.split(',').join(', '), edit: (v) => v.split(',').join('\n'),
      }),
      field('description', 'Description', check.text(1000, false), { input: 'textarea', show: short }),
    ],
  },
  events: {
    perm: 'events', title: 'Events', table: 'events', order: 'starts DESC',
    fields: [
      field('name', 'Name', check.text(80)),
      field('starts', 'Starts (UTC)', check.utcTime, {
        input: 'datetime-local', show: when, edit: (v) => new Date(v).toISOString().slice(0, 16),
      }),
      field('dep', 'From', check.airport(false)),
      field('arr', 'To', check.airport(false)),
      field('link', 'Link', check.link, { show: short }),
      field('description', 'Description', check.text(1000, false), { input: 'textarea', show: short }),
    ],
  },
  airspaces: { // for the "entered an airspace" review rule (Admin > Review rules)
    perm: 'pireps', title: 'Airspaces', table: 'airspaces', order: 'name', toggle: true,
    fields: [
      field('name', 'Name', check.text(60), { ph: 'London FIR' }),
      field('fir', 'FIR code (fills in the centre)', check.optional(check.code(8), null), { ph: 'EGTT' }),
      field('lat', 'Centre latitude (blank = use the FIR)', check.optional(check.number(-90, 90), null), { ph: '-31.2' }),
      field('lon', 'Centre longitude (blank = use the FIR)', check.optional(check.number(-180, 180), null), { ph: '136.8' }),
      field('radius_nm', 'Radius (nm)', check.number(0.5, 2000), { ph: '25' }),
    ],
    // Type an FIR code and the centre is looked up (core/fir.js); or enter the latitude and longitude yourself, which wins.
    resolve: async (row) => {
      if ((row.lat == null) !== (row.lon == null)) bad('Enter both the latitude and longitude, or leave both blank to use the FIR code.');
      if (row.lat != null) return row;
      if (!row.fir) bad('Enter an FIR code, or the centre latitude and longitude.');
      return { ...row, ...(await firCentre(row.fir)) };
    },
    extra: () => html`<p class="muted">FIR centres come from the <a href="https://github.com/vatsimnetwork/vatspy-data-project">VATSpy data project</a> (VATSIM).
It splits some regions differently from ICAO (Australia is in sectors, not YBBB or YMMM): for those, enter the latitude and longitude.</p>`,
  },
  netreq: { // pilots asking for a flying network we don't list (Profile > Preferences); delete a row once it is dealt with
    perm: 'events', title: 'Network requests', table: 'network_requests', order: 'id DESC',
    fields: [field('network', 'Network', check.text(40)), field('pilot', 'Pilot', check.text(120, false))],
  },
  notams: { // notices to pilots (public page /notams): shown from the start time until the end time, if there is one
    perm: 'events', title: 'NOTAMs', table: 'notams', order: 'starts DESC', toggle: true,
    fields: [
      field('title', 'Title', check.text(120), { ph: 'YSSY runway 16R closed', req: true, group: 'Notice', hint: 'Shown in bold. No more than 120 characters.' }),
      field('kind', 'Type', check.oneOf(['info', 'warning', 'closure']), { input: 'select', options: [['info', 'Information'], ['warning', 'Warning'], ['closure', 'Closure']], group: 'Notice', hint: 'How the notice is marked for pilots.' }),
      field('airport', 'Airport', check.airport(false), { group: 'Notice', hint: 'Optional. The airport this notice is about.' }),
      field('starts', 'Start showing (UTC)', check.utcTime, { req: true, group: 'Showing', hint: 'When the notice starts showing to pilots.', input: 'datetime-local', show: when, edit: (v) => new Date(v).toISOString().slice(0, 16) }),
      field('ends', 'Stop showing (UTC)', check.optional(check.utcTime, null), { group: 'Showing', hint: 'Leave empty to keep it showing until you hide it.',
        input: 'datetime-local', show: (v) => (v ? when(v) : 'No end'), edit: (v) => (v ? new Date(v).toISOString().slice(0, 16) : ''),
      }),
      field('body', 'Details', check.text(2000, false), { input: 'textarea', show: short, group: 'Notice' }),
    ],
  },
  resources: { // links for pilots (public page /resources), grouped by category
    perm: 'partners', title: 'Resources', table: 'resources', order: 'category, title', toggle: true,
    fields: [
      field('title', 'Title', check.text(120), { ph: `${VA_NAME} B738 livery` }),
      field('link', 'Link', check.link, { show: short }),
      field('category', 'Category', check.optional(check.text(40), 'Other'), { ph: 'Liveries' }),
      field('description', 'Description (optional)', check.text(500, false), { input: 'textarea', show: short }),
    ],
    bulk: {
      hint: 'Several links, one per line: title, link, category (category optional).',
      ph: 'B738 livery, https://example.com/b738, Liveries', split: /\s*,\s*/, format: 'write TITLE, LINK, CATEGORY, e.g. B738 livery, https://example.com/b738, Liveries',
    },
  },
  ranks: { // a pilot holds the highest rank whose hours and points they have; see rankOf in data.js
    perm: 'users', title: 'Ranks', table: 'ranks', order: 'honorary, min_hours, min_points', // honorary ranks listed last
    fields: [
      field('name', 'Name', check.text(60), { ph: 'First Officer' }),
      field('min_hours', 'Hours needed', check.number(0, 100000), { ph: '50' }),
      field('min_points', 'Points needed', check.optional(check.number(0, 1e7), 0), { ph: '0' }),
      field('discord_role_id', 'Discord role ID (optional)', (v) => {
        const id = check.optional(check.discordId, null)(v);
        // The bot gives this role to every pilot at the rank: a staff or Pilot role here would hand out staff access or strip the Pilot role.
        return id && id === DISCORD.pilotRoleId ? bad('That Discord role is the Pilot role. Use a role only for this rank.') : id;
      }),
      field('honorary', 'Honorary: staff only, not earned by hours', check.yesNo, { input: 'checkbox', show: (v) => (v ? 'Honorary' : ''), hint: 'Its Discord role (if any) goes to all staff, on top of the role for the rank they earned.' }),
    ],
    // A rank's role is given and taken away by the rank sync, so it must not be a department's role (staff.js reads those
    // for staff membership): syncing it would take a department, and its permissions, away from staff.
    // One role per rank: two ranks sharing a role would take it off each other in the rank sync (Codex review).
    resolve: async (row, id, user) => {
      // The bot gives this role to pilots: owner only, as in Staff structure, so nobody hands out a Discord role they choose.
      // Honorary decides who gets it (all staff, or every pilot with the hours), so on a rank with a role that's the owner's too.
      const old = id ? await q('SELECT discord_role_id, honorary FROM ranks WHERE id = ?').get(id) : null;
      if (!isOwner(user) && (row.discord_role_id !== (old?.discord_role_id ?? null) || (old?.discord_role_id && Boolean(old.honorary) !== Boolean(row.honorary)))) {
        bad("Only the owner sets a rank's Discord role, and whether a rank with one is honorary.");
      }
      if (row.discord_role_id && await q('SELECT 1 FROM departments WHERE discord_role_id = ? UNION SELECT 1 FROM staff_positions WHERE discord_role_id = ?').get(row.discord_role_id, row.discord_role_id)) {
        bad('That Discord role belongs to a staff department or position. Use a role only for this rank.');
      }
      if (row.discord_role_id && await q('SELECT 1 FROM ranks WHERE discord_role_id = ? AND id != ?').get(row.discord_role_id, id ?? 0)) {
        bad('Another rank already uses that Discord role. Each rank needs its own role.');
      }
      return row;
    },
    // An honorary rank may have a Discord role: staff who show the honorary rank get it (see discordRank in external.js).
    // A rank whose role is changed or removed, or that becomes (or stops being) honorary: the old role is taken off everyone,
    // so nobody keeps it who shouldn't, and everyone re-syncs (onChange) to get back the role they should have.
    beforeSave: async (id, row) => {
      const old = await q('SELECT discord_role_id, honorary FROM ranks WHERE id = ?').get(id);
      if (old?.discord_role_id && (old.discord_role_id !== row.discord_role_id || Boolean(old.honorary) !== Boolean(row.honorary))) removeRankRole(old.discord_role_id).catch(async (e) => await logError(e, 'Discord rank role removal', null));
    },
    // Deleting a rank: its Discord role is taken off everyone first (later syncs only know the ranks still in the table).
    beforeDelete: async (id) => {
      const old = await q('SELECT discord_role_id FROM ranks WHERE id = ?').get(id);
      if (old?.discord_role_id) removeRankRole(old.discord_role_id).catch(async (e) => await logError(e, 'Discord rank role removal', null));
    },
    onChange: async () => { clearRankCache(); await q('UPDATE users SET rank_id = NULL').run(); }, // role IDs or thresholds changed: everyone re-syncs at their next login or review
  },
};

// Admin page frame. The section menu only shows what this staff member is allowed to use.
export async function adminPage(user, title, body) {
  const perms = await permsOf(user);
  return await layout(`Admin · ${title}`, user, html`<h1>Staff admin</h1>
<nav class="sub" aria-label="Admin sections"><a href="/admin">Overview</a>
${Object.entries(TABLES).filter(([, t]) => perms.has(t.perm)).map(([key, t]) => html`<a href="/admin/${key}">${t.title}</a>`)}
${perms.has('partners') ? html`<a href="/admin/partners">Partners</a>` : ''}
${perms.has('pireps') ? html`<a href="/admin/messages">Pilot messages</a><a href="/admin/review">Review rules</a>` : ''}${perms.has('users') ? html`<a href="/admin/users">Pilots</a><a href="/admin/transfers">vAMSYS transfers</a>` : ''}${user.admin || await isExec(user) ? html`<a href="/admin/staff">Staff structure</a>` : ''}${await isExec(user) ? html`<a href="/admin/settings">Settings</a>` : ''}${user.admin ? html`<a href="/admin/errors">Errors</a><a href="/admin/checks">System checks</a>` : ''}</nav>
<h2>${title}</h2>${body}`);
}
