// Pages anyone can see without logging in: home, ACARS download, live map, routes, tours, events.
import { VA_NAME, VA_SLUG } from '../../../core/brand.js';
import { existsSync } from 'node:fs';
import { ACARS_URL, ACARS_SETUP, DISCORD, PREFIX } from '../../../core/config.js';
import { html, when, toId } from '../../../core/lib.js';
import { q } from '../../../core/db.js';
import { layout, postButton, metarList, routeSearch } from '../../views.js';
import { metar, liveFlights } from '../../../core/external.js';
import { tourProgress, acceptedLegs } from '../../../core/pireps.js';
import { activeRoutes, activeTours, upcomingEvents, hubIcaos, locationOf } from '../../../core/data.js';
import { logoUrl, sendLogo } from '../../../core/partners.js';

export default {
  'GET /': async (req, res, user) => {
    const [weather, live] = await Promise.all([metar(await hubIcaos()), liveFlights()]);
    const events = await upcomingEvents(3);
    const routes = (await activeRoutes()).slice(0, 8);
    const here = user && await locationOf(user); // a pilot can only book flights from the airport they are at
    const partners = await q('SELECT name, link, description, discount_code FROM partners WHERE active = 1 ORDER BY name LIMIT 4').all();
    return await layout('Home', user, html`<section class="hero"><h1>${VA_NAME} Virtual Airline</h1>
<p>Book a flight, plan it in SimBrief, fly it on VATSIM or IVAO and let ${VA_NAME} ACARS file your report.</p>
<p>${user
    ? html`<a class="btn" href="/dashboard">Pilot dashboard</a>`
    : html`<a class="btn" href="/register">Join ${VA_NAME}</a> <a class="btn alt" href="/login">Log in</a>`}
<a class="btn alt" href="${ACARS_URL}">Get ${VA_NAME} ACARS</a>
${DISCORD.invite ? html`<a class="btn alt" href="${DISCORD.invite}" rel="noopener">Join our Discord</a>` : ''}</p></section>

<section class="card"><h2>Timetable</h2>
${routes.length ? html`<div class="scroll" role="region" tabindex="0" aria-label="Timetable"><table><thead><tr>
<th>Flight</th><th>From</th><th>To</th><th>Aircraft</th><th><span class="sr-only">Book</span></th></tr></thead><tbody>
${routes.map((r) => html`<tr><td><code>${r.flight}</code></td><td><code>${r.dep}</code></td><td><code>${r.arr}</code></td><td><code>${r.aircraft}</code></td>
<td><div class="actions">${user && r.dep === here ? postButton('/book', { route_id: r.id }, `Book ${r.flight}`, 'small alt') : ''}</div></td></tr>`)}</tbody></table></div>`
  : html`<p class="empty">No routes are open yet.</p>`}
<p>${user ? '' : html`<a href="/login">Log in to book a flight</a> `}<a href="/routes">All routes</a></p></section>

${partners.length ? html`<section class="card"><h2>Partners</h2>
<ul class="list">${partners.map((p) => html`<li><b>${p.link ? html`<a href="${p.link}" rel="noopener">${p.name}</a>` : p.name}</b> <span class="muted">${p.description || ''}</span>${p.discount_code ? html` Discount code: <code data-copy="${p.discount_code}">${p.discount_code}</code>` : ''}</li>`)}</ul>
<p><a href="/partners">All partners</a></p></section>` : ''}

<section class="card"><h2>Live now</h2>
<p>${live.length} ${VA_NAME} flight${live.length === 1 ? '' : 's'} online. <a href="/map">Open the live map</a></p></section>

${events.length ? html`<section class="card"><h2>Upcoming events</h2>
<ul class="list">${events.map((e) => html`<li><b>${e.name}</b> ${when(e.starts)}</li>`)}</ul>
<p><a href="/events">All events</a></p></section>` : ''}

<section class="card"><h2>Hub weather</h2>${metarList(weather)}</section>`);
  },

  'GET /acars': async (req, res, user) => await layout('ACARS', user, html`<section class="card"><h1>${VA_NAME} ACARS</h1>
<p>Tracks your flight in MSFS 2020/2024, Prepar3D, FSX and X-Plane 11/12, then files your PIREP automatically.</p>
${existsSync(ACARS_SETUP)
    ? html`<p><a class="btn" href="/download/vqfa-acars-setup.exe">Download for Windows</a></p>`
    : html`<p class="muted">Download not published yet.</p>`}
<ol><li>Run <b>${VA_SLUG}-acars-setup.exe</b>. No admin rights needed. It adds ${VA_NAME} ACARS to your Start menu (and desktop, if you tick it).
If Windows SmartScreen warns you, press <b>More info</b>, then <b>Run anyway</b>. The app keeps itself up to date: when a new version is out, it installs it the next time you open it (never mid-flight).</li>
<li>Press <b>Log in</b> in the app, log in to the crew centre in your browser and type the code the app shows.</li>
<li>Pick a booking, press Start, fly. After you park, press File PIREP.</li>
<li>X-Plane only: no setup needed. MSFS/P3D/FSX: start the sim first.</li></ol></section>`),

  'GET /map': async (req, res, user) => await layout('Live map', user, html`<h1>Live map</h1>
<div id="map" role="region" aria-label="Map of live ${VA_NAME} flights"><p class="card">The map loads its code from cdnjs (Cloudflare) and its images
from OpenStreetMap, which will see your IP address. <button id="show-map">Show map</button></p></div>
<fieldset class="map-layers"><legend>Show on the map</legend>
<label class="check"><input type="checkbox" id="show-net" checked> <span class="key key-net" aria-hidden="true"></span> Network traffic (VATSIM and IVAO, ${PREFIX} callsigns)</label>
<label>Network <select id="net-filter"><option value="">VATSIM and IVAO</option>${['VATSIM', 'IVAO'].map((n) => html`<option${user?.pref_network === n ? html` selected` : ''}>${n}</option>`)}</select></label>
<label class="check"><input type="checkbox" id="show-acars" checked> <span class="key key-acars" aria-hidden="true"></span> Pilots flying with ${VA_NAME} ACARS</label></fieldset>
<h2 id="net-heading">Network traffic</h2><ul id="flights-net" class="list"></ul>
<h2 id="acars-heading">Flying with ACARS</h2><ul id="flights-acars" class="list"></ul><script src="/map.js"></script>`),

  // Notices to pilots: shown from their start time until their end time (if any).
  'GET /notams': async (req, res, user) => {
    const now = Date.now();
    const notams = await q('SELECT * FROM notams WHERE active = 1 AND starts <= ? AND (ends IS NULL OR ends > ?) ORDER BY starts DESC').all(now, now);
    return await layout('NOTAMs', user, html`<h1>NOTAMs</h1><p class="muted">Notices from ${VA_NAME} staff: closures, events and operations. Times are UTC.</p>
${notams.length ? notams.map((n) => html`<section class="card"><h2>${n.title} <span class="badge ${n.kind === 'info' ? 'ok' : 'warn'}">${{ info: 'Information', warning: 'Warning', closure: 'Closure' }[n.kind] ?? 'Information'}</span></h2>
<p><b>${n.airport ?? 'All airports'}</b> · from ${when(n.starts)}${n.ends ? html` until ${when(n.ends)}` : ''}</p>
${n.body ? html`<p>${n.body}</p>` : ''}</section>`) : html`<p class="muted">No NOTAMs right now.</p>`}`);
  },

  // Useful links staff have collected (liveries, scenery, tools), grouped by category.
  'GET /resources': async (req, res, user) => {
    const items = await q('SELECT * FROM resources WHERE active = 1 ORDER BY category, title').all();
    const groups = [...new Set(items.map((r) => r.category))];
    return await layout('Resources', user, html`<h1>Resources</h1><p class="muted">Liveries, scenery and tools other people have made. They are not run by ${VA_NAME}, so check each one before you use it.</p>
<section class="card"><h2>Airports and aircraft</h2><p><a class="btn alt" href="/airport">Airports: routes, weather and ATC</a> <a class="btn alt" href="/aircraft">Aircraft: fleet and SimBrief profiles</a></p></section>
${groups.length ? groups.map((g) => html`<section class="card"><h2>${g}</h2><ul class="list">${items.filter((r) => r.category === g).map((r) => html`<li><div>
<a href="${r.link}" rel="noopener nofollow" target="_blank">${r.title}</a>${r.description ? html`<p class="muted">${r.description}</p>` : ''}</div></li>`)}</ul></section>`)
  : html`<p class="muted">Nothing here yet.</p>`}`);
  },

  'GET /routes': async (req, res, user, f) => {
    const search = String(f.q || '').trim().slice(0, 40);
    const words = search.toUpperCase().split(/\s+/).filter(Boolean); // every word must match somewhere in the row
    const routes = (await activeRoutes()).filter((r) => words.every((w) =>
      [r.flight, r.dep, r.arr, r.aircraft, r.dep_name, r.arr_name].some((v) => String(v ?? '').toUpperCase().includes(w))));
    if (!routes.length) return await layout('Routes', user, html`<h1>Routes</h1>${routeSearch(search)}
<p class="muted">${search ? html`No routes match "${search}". <a href="/routes">Show all</a>.` : 'No routes yet.'}</p>`);
    const here = user && await locationOf(user);
    return await layout('Routes', user, html`<h1>Routes</h1>
${here ? html`<p>You're at <b>${here}</b>. Book flights from there, or <a href="/book">jumpseat on the globe</a>.</p>` : ''}
${routeSearch(search)}<div class="scroll" role="region" tabindex="0" aria-label="Routes"><table>
<thead><tr><th>Flight</th><th>From</th><th>To</th><th>Times (UTC)</th><th>Aircraft</th><th></th></tr></thead><tbody>
${routes.map((r) => html`<tr><td>${r.flight}</td>
<td>${r.dep} <span class="muted">${r.dep_name}</span></td><td>${r.arr} <span class="muted">${r.arr_name}</span></td>
<td>${r.dep_time || r.arr_time ? `${r.dep_time ?? '–'}–${r.arr_time ?? '–'}` : '–'}</td>
<td>${r.aircraft}${r.remarks ? html`<br><span class="muted">${r.remarks}</span>` : ''}</td>
<td>${!user ? html`<a href="/login">Log in to book</a>` : r.dep === here ? postButton('/book', { route_id: r.id }, 'Book') : ''}</td></tr>`)}
</tbody></table></div>`);
  },

  'GET /tours': async (req, res, user) => {
    const tours = await activeTours();
    if (!tours.length) return await layout('Tours', user, html`<h1>Tours</h1><p class="muted">No tours yet.</p>`);
    const pireps = user && await acceptedLegs(user.id);
    return await layout('Tours', user, html`<h1>Tours</h1>${tours.map((t) => {
      const progress = user ? tourProgress(t, pireps) : null;
      const flown = (i) => progress && i < progress.done;
      return html`<section class="card"><h2>${t.name}</h2>${t.description ? html`<p>${t.description}</p>` : ''}
<ol class="legs">${t.legs.split(',').map((leg, i) => html`<li class="${flown(i) ? 'done' : ''}">
${leg.replace('-', ' → ')}${flown(i) ? ' ✓' : ''}</li>`)}</ol>
${progress ? html`<p><b>${progress.done === progress.total ? 'Completed!' : `${progress.done} of ${progress.total} legs flown`}</b>
<span class="muted">Fly the legs in order; each counts once its PIREP is accepted.</span></p>` : ''}</section>`;
    })}`);
  },

  'GET /events': async (req, res, user) => {
    const events = await upcomingEvents();
    if (!events.length) return await layout('Events', user, html`<h1>Events</h1><p class="muted">No upcoming events.</p>`);
    const routes = await activeRoutes();
    return await layout('Events', user, html`<h1>Events</h1>${events.map((e) => {
      const route = e.arr && routes.find((r) => r.dep === e.dep && r.arr === e.arr); // the event's flight, if it's on the timetable
      return html`<section class="card"><h2>${e.name}</h2>
<p><b>${when(e.starts)}</b>${e.dep ? html` · ${e.dep}${e.arr ? html` → ${e.arr}` : ''}` : ''}</p>
${e.description ? html`<p>${e.description}</p>` : ''}
${route ? html`<p>${user ? postButton('/book', { route_id: route.id }, `Book ${route.flight}`) : html`<a href="/login">Log in to book ${route.flight}</a>`}</p>` : ''}
${e.link ? html`<p><a href="${e.link}" rel="noopener nofollow">More info</a></p>` : ''}</section>`;
    })}`);
  },

  // Each partner: a logo if staff added one (Admin > Partners), the name (a link to their website if they have one), what they
  // offer, and a discount code members can use with them. The "Copy" button beside a code is added by /site.js.
  'GET /partners': async (req, res, user) => {
    const partners = await q(`SELECT p.id, p.name, p.link, p.description, p.discount_code, i.updated AS logo FROM partners p
      LEFT JOIN partner_images i ON i.partner_id = p.id WHERE p.active = 1 ORDER BY p.name`).all();
    return await layout('Partners', user, html`<h1>Partners</h1>${partners.length
      ? partners.map((p) => {
        const logo = p.logo ? html`<img class="partner-logo" src="${logoUrl(p.id, p.logo)}" alt="${p.name} logo" loading="lazy">` : '';
        return html`<section class="card partner">
${logo ? (p.link ? html`<a href="${p.link}" rel="noopener" tabindex="-1" aria-hidden="true">${logo}</a>` : logo) : ''}
<div><h2>${p.link ? html`<a href="${p.link}" rel="noopener">${p.name}</a>` : p.name}</h2>
${p.description ? html`<p>${p.description}</p>` : ''}
${p.discount_code ? html`<p class="discount">Discount code: <code data-copy="${p.discount_code}">${p.discount_code}</code></p>` : ''}</div></section>`;
      })
      : html`<p class="muted">No partners yet.</p>`}`);
  },

  // A shown partner's logo (staff see every partner's at /admin/partners/image).
  'GET /partners/image': async (req, res, user, f) => await sendLogo(res, toId(f.id)),
};
