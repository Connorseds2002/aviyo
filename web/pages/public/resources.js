// Resources > Airports and Aircraft: one page per airport (routes, weather, who is online) and the fleet by type with each
// registration and any SimBrief profile staff added. Public, like /resources.
import { VA_NAME } from '../../../core/brand.js';
import { q } from '../../../core/db.js';
import { html, icao, HttpError } from '../../../core/lib.js';
import { activeRoutes } from '../../../core/data.js';
import { metar, taf, ivaoAirportAtcChecked } from '../../../core/external.js';
import { layout } from '../../views.js';

const num = (v) => (Number.isFinite(v) ? v : null);

// A METAR from aviationweather.gov in plain words. Only the fields that are there are shown.
const decodeMetar = (m) => {
  const wind = num(m.wspd) == null ? null : `${m.wdir === 'VRB' || m.wdir == null ? 'variable' : `${m.wdir}°`} at ${m.wspd} kt${num(m.wgst) ? `, gusting ${m.wgst} kt` : ''}`;
  return [
    wind && ['Wind', wind], m.visib != null && ['Visibility', `${m.visib} sm`],
    num(m.temp) != null && ['Temperature', `${m.temp}°C${num(m.dewp) != null ? ` (dew point ${m.dewp}°C)` : ''}`],
    num(m.altim) != null && ['Pressure (QNH)', `${Math.round(m.altim)} hPa`], m.fltCat && ['Flight category', m.fltCat],
  ].filter(Boolean);
};

export default {
  'GET /airport': async (req, res, user, f) => {
    const code = icao(f.icao);
    if (!code) {
      const list = await q('SELECT icao, name, country, hub FROM airports ORDER BY hub DESC, icao').all();
      return await layout('Airports', user, html`<h1>Airports</h1><p><a href="/resources">Back to resources</a></p>
<section class="card">${list.length ? html`<ul class="list">${list.map((a) => html`<li><a href="/airport?icao=${a.icao}"><b>${a.icao}</b> ${a.name}</a> <span class="muted">${a.country ?? ''}${a.hub ? ' · hub' : ''}</span></li>`)}</ul>` : html`<p class="muted">No airports yet.</p>`}</section>`);
    }
    const airport = await q('SELECT * FROM airports WHERE icao = ?').get(code);
    const routes = (await activeRoutes()).filter((r) => r.dep === code || r.arr === code);
    // Weather only for airports we know (ours, on a route, or an alternate): any code would let a script make the server fetch
    // and keep weather for thousands of airports.
    const known = airport || routes.length || await q("SELECT 1 FROM airports WHERE CONCAT(',', alternates, ',') LIKE ?").get(`%,${code},%`);
    if (!known) throw new HttpError(404, `We don't fly to ${code}.`);
    const [m, t, feed] = await Promise.all([metar([code]), taf([code]), ivaoAirportAtcChecked(code).catch(() => null)]);
    const atc = feed?.atc ?? null;
    const wx = m[0] ?? null;
    return await layout(airport?.name ?? code, user, html`<h1>${code}${airport ? html` ${airport.name}` : ''}</h1>
<p class="muted">${airport?.country ?? ''}${airport?.hub ? ` · ${VA_NAME} hub` : ''} · <a href="/airport">All airports</a> · <a href="/resources">Resources</a></p>
${airport?.alternates ? html`<p>Preferred alternates: ${airport.alternates.split(',').map((a, i) => html`${i ? ', ' : ''}<a href="/airport?icao=${a}">${a}</a>`)}</p>` : ''}
<section class="card"><h2>Where ${VA_NAME} flies</h2>${routes.length ? html`<ul class="list">${routes.map((r) => html`<li>${r.flight} ${r.dep === code ? html`to <a href="/airport?icao=${r.arr}">${r.arr}</a>` : html`from <a href="/airport?icao=${r.dep}">${r.dep}</a>`} <span class="muted">${r.aircraft}</span></li>`)}</ul>` : html`<p class="muted">No routes use this airport yet.</p>`}</section>
<section class="card"><h2>Weather</h2>
${wx ? html`<p><code>${wx.rawOb}</code></p><dl>${decodeMetar(wx).map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>` : html`<p class="muted">No METAR available right now.</p>`}
${t[0]?.rawTAF ? html`<h3>Forecast (TAF)</h3><p><code>${t[0].rawTAF}</code></p>` : ''}
<p><a class="btn alt" href="https://metar-taf.com/${code}" rel="noopener" target="_blank">Full METAR and TAF decoding on metar-taf.com</a></p></section>
<section class="card"><h2>Air traffic control</h2>
${!feed ? html`<p class="muted">The IVAO feed isn't available right now, so we can't say who is online.</p>` : atc ? html`<p>Online on IVAO now:</p><ul class="list">${atc.map((a) => html`<li>${a.callsign} ${a.frequency ?? ''}</li>`)}</ul>` : html`<p class="muted">Nobody is online at this airport on IVAO right now.</p>`}
<p><a class="btn alt" href="https://map.vatsim.net/" rel="noopener" target="_blank">VATSIM map</a> <a class="btn alt" href="https://webeye.ivao.aero/" rel="noopener" target="_blank">IVAO Webeye map</a></p></section>`);
  },

  'GET /aircraft': async (req, res, user) => {
    const rows = await q('SELECT type, reg, name, simbrief FROM aircraft WHERE active = 1 ORDER BY type, reg').all();
    const types = [...new Set(rows.map((r) => r.type))];
    return await layout('Aircraft', user, html`<h1>Aircraft</h1><p><a href="/resources">Back to resources</a></p>
${types.length ? types.map((t) => html`<section class="card"><h2>${t}</h2><ul class="list">${rows.filter((r) => r.type === t).map((r) => {
    const link = /^https?:\/\/\S+$/.test(String(r.simbrief ?? '').trim()) ? String(r.simbrief).trim().slice(0, 500) : null; // a plain profile ID is shown as text
    return html`<li><b>${r.reg}</b>${r.name ? html` ${r.name}` : ''}${r.simbrief ? (link ? html` · <a href="${link}" rel="noopener nofollow" target="_blank">SimBrief profile</a>` : html` · <span class="muted">SimBrief: ${r.simbrief}</span>`) : ''}</li>`;
  })}</ul></section>`) : html`<p class="muted">No aircraft yet.</p>`}`);
  },
};
