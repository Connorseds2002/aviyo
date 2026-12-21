// Book a flight on a 3D globe: /book on the website (starts itself on #book-globe; or call bookingGlobe(root, { base, headers, onBooked })).
// Talks to the JSON API in api/booking.js (base '/api/'). vQFA ACARS books with its own list instead (acars/ui.html).
// The panel works on its own (type an airport); the globe loads from jsdelivr only when the pilot asks, like the live map,
// because that sends their IP address to another site.
(() => {
  // These two addresses are also in the Content Security Policy in server.js: change both together.
  const GLOBE = 'https://cdn.jsdelivr.net/npm/globe.gl@2.46.2/dist/globe.gl.min.js';
  // The browser refuses it if jsdelivr ever serves different bytes: this code runs with the pilot's login.
  const GLOBE_SRI = 'sha384-1uolMBZ25k3zJcNwCLEv49+L+m2dZudqAzsoSAJfQTzDCSBxJzrMuZ2dkp/5JKiT';
  const EARTH = 'https://cdn.jsdelivr.net/npm/three-globe@2.45.6/example/img/earth-dark.jpg';
  const RINGS_NM = [500, 1000, 2000, 3000];
  // Weather overlays: [key, label, grid field, colour, full colour at]. Barbs draw arrows-with-feathers; the rest shade grid squares.
  const LAYERS = [
    ['wind', 'Wind speed', 'wind', '56,189,248', 60], ['windBarbs', 'Wind barbs', 'wind', '#7dd3fc'],
    ['gust', 'Wind gusts', 'gust', '251,146,60', 80], ['gustBarbs', 'Gust barbs', 'gust', '#fdba74'],
    ['low', 'Low clouds (sfc–FL065)', 'low', '226,232,240', 100], ['mid', 'Mid clouds (FL065–200)', 'mid', '203,213,225', 100],
    ['high', 'High clouds (>FL200)', 'high', '186,198,214', 100], ['total', 'Total cloud cover', 'total', '241,245,249', 100],
    ['vis', 'Surface visibility (shaded when poor)', 'vis', '250,204,21', 10000],
  ];
  const CSS = `
.bk { --bk-bg: #0f1420; --bk-card: #171e2e; --bk-line: #2a3347; --bk-text: #e8ecf4; --bk-muted: #9aa5bb; --bk-accent: #3b6fd8; --bk-warn: #f5b42a;
  display: grid; grid-template-columns: minmax(280px, 340px) 1fr; background: var(--bk-bg); color: var(--bk-text); border-radius: 14px; overflow: hidden;
  font-size: 14px; position: relative; min-height: 620px; }
.bk * { box-sizing: border-box; }
.bk-panel { padding: 14px; display: grid; gap: 10px; align-content: start; border-right: 1px solid var(--bk-line); }
.bk-panel h2 { margin: 0; font-size: 1.15rem; } .bk-panel p { margin: 0; }
.bk-muted { color: var(--bk-muted); font-size: .8rem; }
.bk-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.bk-card { background: var(--bk-card); border: 1px solid var(--bk-line); border-radius: 10px; padding: 8px 10px; min-width: 0; }
.bk-card b { display: block; } .bk-tag { font-size: .75rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--bk-warn); }
.bk-card .bk-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: block; }
.bk-card input { width: 100%; margin-top: 4px; padding: 5px 7px; border-radius: 6px; border: 1px solid var(--bk-line); background: var(--bk-bg); color: inherit; font: inherit; }
.bk button, .bk a.bk-btn { font: inherit; color: inherit; background: transparent; border: 1px solid var(--bk-line); border-radius: 8px; padding: 7px 10px; cursor: pointer; text-decoration: none; text-align: center; }
.bk button.bk-primary { background: var(--bk-accent); border-color: var(--bk-accent); color: #fff; font-weight: 700; }
.bk fieldset { border: 1px solid var(--bk-line); border-radius: 10px; margin: 0; padding: 6px 10px; display: grid; gap: 2px; }
.bk legend { font-size: .75rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--bk-muted); }
.bk label.bk-toggle { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 3px 0; cursor: pointer; font-weight: 400; margin: 0; }
.bk ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.bk li { display: flex; align-items: center; justify-content: space-between; gap: 8px; background: var(--bk-card); border: 1px solid var(--bk-line); border-radius: 8px; padding: 6px 10px; }
.bk-msg { background: var(--bk-card); border-left: 3px solid var(--bk-accent); padding: 8px 10px; border-radius: 6px; }
.bk-msg.bad { border-color: #ff7b72; color: #ffb4ae; }
.bk-metar { font-family: ui-monospace, Consolas, monospace; font-size: .8rem; white-space: pre-wrap; font-variant-numeric: slashed-zero; }
.bk-globe { position: relative; min-height: 420px; overflow: hidden; }
.bk-consent { position: absolute; inset: 0; display: grid; place-content: center; gap: 10px; text-align: center; padding: 24px; max-width: 420px; margin: auto; }
.bk-filters { position: absolute; top: 10px; right: 10px; z-index: 2; background: var(--bk-card); border: 1px solid var(--bk-line); border-radius: 8px; padding: 6px 10px; }
.bk-filters summary, .bk-help summary { cursor: pointer; font-weight: 700; }
.bk-filters select { display: block; margin-top: 6px; font: inherit; }
.bk-help { position: absolute; bottom: 10px; right: 10px; z-index: 2; max-width: 320px; background: var(--bk-card); border: 1px solid var(--bk-line); border-radius: 10px; padding: 8px 12px; }
.bk-help ol { padding-left: 18px; margin: 8px 0; display: grid; gap: 4px; }
.bk .bk-pin { pointer-events: auto; cursor: pointer; display: grid; justify-items: center; gap: 1px; color: #fff; font: 700 10px system-ui, sans-serif; transform: translate(-50%, -50%); background: none; border: 0; padding: 0; }
.bk-pin span:first-child { width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: #8b93a7; border: 2px solid #1b2130; font-size: 12px; }
.bk-pin.here span:first-child { background: #3b6fd8; } .bk-pin.dest span:first-child { background: #c9ced9; color: #1b2130; }
.bk-pin.picked span:first-child { background: #f5b42a; color: #1b2130; } .bk-pin.other span:first-child { width: 12px; height: 12px; background: #5b6478; font-size: 0; }
.bk-pin.other span:last-child { display: none; }
.bk-barb { pointer-events: none; transform: translate(-50%, -50%); }
@media (max-width: 760px) { .bk { grid-template-columns: 1fr; } .bk-panel { border-right: 0; border-bottom: 1px solid var(--bk-line); } .bk-help { position: static; max-width: none; margin: 8px; } }`;

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null)); return e; };
  const D = Math.PI / 180;
  // Points nm nautical miles from lat/lon in every direction, for a range ring.
  const ring = (lat, lon, nm) => {
    const r = nm / 3440.065, p = lat * D;
    return Array.from({ length: 73 }, (_, i) => {
      const t = i * 5 * D, p2 = Math.asin(Math.sin(p) * Math.cos(r) + Math.cos(p) * Math.sin(r) * Math.cos(t));
      return [p2 / D, lon + Math.atan2(Math.sin(t) * Math.sin(r) * Math.cos(p), Math.cos(r) - Math.sin(p) * Math.sin(p2)) / D];
    });
  };
  // A standard wind barb pointing into the wind: pennant 50 kt, long feather 10 kt, short 5 kt.
  // Built as SVG text, so only numbers go in: the weather comes from another website, through the crew centre.
  const barb = (kt, dir, color) => {
    dir = Number(dir) || 0;
    let s = Math.round((Number(kt) || 0) / 5) * 5, y = 4, d = 'M20 20V4';
    if (s < 5) return `<svg width="28" height="28" viewBox="0 0 40 40"><circle cx="20" cy="20" r="4" fill="none" stroke="${color}" stroke-width="2"/></svg>`;
    for (; s >= 50; s -= 50, y += 6) d += `M20 ${y}l10 3-10 3z`;
    for (; s >= 10; s -= 10, y += 4) d += `M20 ${y}l10-4`;
    if (s >= 5) d += `M20 ${y === 4 ? 8 : y}l5-2`;
    return `<svg width="28" height="28" viewBox="0 0 40 40" style="transform:rotate(${dir}deg)"><path d="${d}" stroke="${color}" fill="${color}" stroke-width="2"/></svg>`;
  };

  window.bookingGlobe = (root, { base = '/api/', headers = {}, onBooked = () => {} } = {}) => {
    if (!document.getElementById('bk-css')) document.head.append(el('style', { id: 'bk-css', textContent: CSS }));
    const api = async (path, body) => {
      const r = await fetch(base + path, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `The crew centre replied ${r.status}`);
      return j;
    };
    const st = { data: null, dest: null, aircraft: '', jumpseat: false, rings: false, route: true, layers: new Set(), wx: null, msg: null, metar: null };
    let globe = null;
    let focusNext = null; // after a redraw, put keyboard focus here (rebuilding the panel would drop it)

    const panel = el('div', { className: 'bk-panel' });
    const globeBox = el('div', { className: 'bk-globe' });
    root.replaceChildren(el('div', { className: 'bk' }, panel, globeBox));

    const byIcao = () => new Map(st.data.airports.map((a) => [a.icao, a]));
    const fromHere = () => st.data.routes.filter((r) => r.dep === st.data.location && (!st.aircraft || r.aircraft.split(',').includes(st.aircraft)));
    const dests = () => [...new Set(fromHere().map((r) => r.arr))];
    const say = (text, bad = false, link = null) => { st.msg = { text, bad, link }; focusNext = '.bk-msg'; draw(); };

    async function load() {
      try { st.data = await api('book/map'); } catch (e) { panel.replaceChildren(el('p', { className: 'bk-msg bad', textContent: e.message })); return; }
      if (st.dest && !dests().includes(st.dest)) st.dest = null;
      draw(); centre();
    }
    async function book(route) {
      try {
        const b = await api('book', { route_id: route.id });
        say(`Booked ${b.flight} ${b.dep} → ${b.arr}. Plan it in SimBrief next.`, false, b.simbrief);
        onBooked(b); await load();
      } catch (e) { say(e.message, true); }
    }
    async function jumpseat(icao) {
      if (!confirm(`Jumpseat to ${icao}? You'll move there without flying, and book flights from there.`)) return;
      try { await api('jumpseat', { icao }); st.dest = null; st.aircraft = ''; filters.open = false; st.msg = { text: `You're now at ${icao}.` }; focusNext = '.bk-msg'; await load(); } catch (e) { say(e.message, true); }
    }
    function pick(icao) {
      if (icao === st.data.location) return;
      if (dests().includes(icao)) { st.dest = icao; st.metar = null; focusNext = '.bk-book'; draw(); }
      else if (st.jumpseat) jumpseat(icao);
    }
    async function toggleLayer(key, on) {
      if (on) st.layers.add(key); else st.layers.delete(key);
      if (on && !st.wx) { try { st.wx = await api('weather'); } catch (e) { say(e.message, true); } }
      if (on && st.wx && !st.wx.length) say('Weather is unavailable right now. Try again later.', true);
      drawGlobe();
    }

    function draw() {
      if (!st.data) return;
      const d = st.data, places = byIcao(), here = places.get(d.location), dest = st.dest && places.get(st.dest);
      const toggle = (label, checked, onchange) => el('label', { className: 'bk-toggle' }, label, el('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) }));
      const arrivals = el('datalist', { id: 'bk-dests' }, ...dests().map((i) => el('option', { value: i, label: places.get(i)?.name || '' })));
      const arrival = el('input', { value: st.dest || '', placeholder: 'Type or click the map', ariaLabel: 'Arrival airport' });
      arrival.setAttribute('list', 'bk-dests');
      arrival.onchange = () => { const v = arrival.value.trim().toUpperCase().slice(0, 4); if (dests().includes(v)) pick(v); else if (v) say(`No flights from ${d.location} to ${v}.`, true); };
      const flights = dest ? fromHere().filter((r) => r.arr === st.dest) : [];

      panel.replaceChildren(...[
        el('div', {}, el('h2', { textContent: 'Book a flight' }), el('p', { className: 'bk-muted bk-sub', textContent: st.jumpseat ? 'Click a marked airport to jumpseat there' : 'Select a destination airport' })),
        el('div', { className: 'bk-cards' },
          el('div', { className: 'bk-card' }, el('span', { className: 'bk-tag', textContent: 'Current location' }), el('b', { textContent: d.location }),
            el('span', { className: 'bk-name bk-muted', textContent: here?.name || '' })),
          el('div', { className: 'bk-card' }, el('span', { className: 'bk-tag', textContent: 'Arrival', style: 'color:#4ac26b' }),
            dest ? el('span', { className: 'bk-name bk-muted', textContent: dest.name }) : null, arrival, arrivals)),
        st.msg ? el('p', { className: `bk-msg${st.msg.bad ? ' bad' : ''}`, role: st.msg.bad ? 'alert' : 'status', tabIndex: -1, textContent: st.msg.text },
          st.msg.link ? el('span', {}, ' ', el('a', { href: st.msg.link, target: '_blank', rel: 'noopener', textContent: 'Plan in SimBrief →' })) : null) : null,
        flights.length ? el('ul', { ariaLabel: `Flights to ${st.dest}` }, ...flights.map((r) => el('li', {},
          el('span', {}, el('b', { textContent: r.flight }), ` ${r.dep} → ${r.arr} · ${r.aircraft.split(',').join(', ')}`),
          el('button', { className: 'bk-primary bk-book', textContent: 'Book', onclick: () => book(r) })))) : null,
        dests().length ? el('button', { textContent: '⇅ Pick random destination', onclick: () => { const all = dests(); pick(all[Math.floor(Math.random() * all.length)]); } })
          : el('p', { className: 'bk-muted', textContent: `No flights leave ${d.location}${st.aircraft ? ` on a ${st.aircraft}` : ''}. Turn on jumpseat airports to move somewhere else.` }),
        el('fieldset', {}, el('legend', { textContent: 'Map' }),
          toggle(`Range rings (${RINGS_NM.join(' / ')} nm)`, st.rings, (on) => { st.rings = on; drawGlobe(); }),
          d.plan?.path?.length > 1 ? toggle('Latest SimBrief route', st.route, (on) => { st.route = on; drawGlobe(); }) : null,
          toggle('Jumpseat airports', st.jumpseat, (on) => {
            st.jumpseat = on; drawGlobe(); // not draw(): keep the keyboard on this checkbox
            panel.querySelector('.bk-sub').textContent = on ? 'Click a marked airport to jumpseat there' : 'Select a destination airport';
          })),
        el('fieldset', {}, el('legend', { textContent: 'Weather (current, coarse grid)' }),
          ...LAYERS.map(([key, label]) => toggle(label, st.layers.has(key), (on) => toggleLayer(key, on)))),
        el('button', { className: 'bk-primary', textContent: `ⓘ ${st.dest || d.location} info`, onclick: async () => {
          const icao = st.dest || d.location;
          try { st.metar = { icao, raw: (await api(`metar?icao=${icao}`)).raw || 'No METAR available.' }; } catch (e) { st.metar = { icao, raw: e.message }; }
          draw();
        } }),
        st.metar ? el('p', { className: 'bk-card bk-metar', textContent: `${places.get(st.metar.icao)?.name || st.metar.icao}\n${st.metar.raw}` }) : null,
        d.plan ? el('div', { className: 'bk-card' }, el('p', { textContent: `Latest SimBrief plan: ${d.plan.flight} ${d.plan.dep || '?'} → ${d.plan.arr || '?'}${d.plan.alternate ? ` (alternate ${d.plan.alternate})` : ''}` }),
          el('p', { className: 'bk-muted', textContent: [d.plan.aircraft, d.plan.distance && `${d.plan.distance} nm`, d.plan.enroute && `${Math.floor(d.plan.enroute / 3600)}h ${String(Math.floor(d.plan.enroute % 3600 / 60)).padStart(2, '0')}m en route`,
            d.plan.fuel && `fuel ${d.plan.fuel} ${d.plan.units}`, d.plan.reserve && `reserve ${d.plan.reserve} ${d.plan.units}`].filter(Boolean).join(' · ') })) : null,
        d.bookings.length ? el('div', {}, el('p', { className: 'bk-muted', textContent: 'Your bookings' }), el('ul', {}, ...d.bookings.map((b) => el('li', {},
          el('span', { textContent: `${b.flight} ${b.dep} → ${b.arr}` }), el('a', { className: 'bk-btn', href: b.simbrief, target: '_blank', rel: 'noopener', textContent: 'Plan in SimBrief' }))))) : null,
        el('button', { className: 'bk-reset', textContent: '↺ Reset map', onclick: () => { focusNext = '.bk-reset'; Object.assign(st, { dest: null, jumpseat: false, rings: false, aircraft: '', msg: null, metar: null }); st.layers.clear(); draw(); centre(); } }),
      ].filter(Boolean)); // replaceChildren would print null as text
      if (focusNext) panel.querySelector(focusNext)?.focus();
      focusNext = null;
      drawGlobe();
    }

    function drawGlobe() {
      if (!globe) return;
      const d = st.data, places = byIcao(), here = places.get(d.location), ds = new Set(dests());
      const marker = (a) => {
        const kind = a.icao === d.location ? 'here' : a.icao === st.dest ? 'picked' : ds.has(a.icao) ? 'dest' : 'other';
        const b = el('button', { className: `bk-pin ${kind}`, title: a.name, ariaLabel: `${a.icao} ${a.name}`, onclick: () => pick(a.icao) },
          el('span', { textContent: kind === 'here' ? '●' : a.hub ? '⌂' : '✈' }), el('span', { textContent: a.icao }));
        if (kind === 'other' && !(st.jumpseat && a.jumpseat !== false)) b.tabIndex = -1;
        return b;
      };
      const pins = d.airports.filter((a) => a.icao === d.location || ds.has(a.icao) || (st.jumpseat && a.jumpseat !== false)).map((a) => ({ ...a, pin: true }));
      const barbs = st.wx ? LAYERS.filter(([k, , , , max]) => st.layers.has(k) && !max).flatMap(([, , f, color]) => st.wx.map((w) => ({ ...w, barb: barb(w[f], w.dir, color) }))) : [];
      globe.htmlElementsData([...barbs, ...pins])
        .htmlElement((x) => (x.pin ? marker(x) : Object.assign(el('div', { className: 'bk-barb' }), { innerHTML: x.barb })));
      globe.arcsData(here ? [...ds].map((i) => places.get(i)).filter(Boolean).map((a) => ({ a: here, b: a, on: a.icao === st.dest })) : [])
        .arcColor((x) => (x.on ? '#f5b42a' : 'rgba(255,255,255,.35)')).arcStroke((x) => (x.on ? 0.6 : 0.25));
      const route = st.route && d.plan?.path?.length > 1 ? [Object.assign([...d.plan.path], { route: true })] : [];
      globe.pathsData([...(st.rings && here ? RINGS_NM.map((nm) => ring(here.lat, here.lon, nm)) : []), ...route]);
      // Grid squares shaded by each scalar layer that's on; visibility shades poor visibility, not good.
      const tiles = st.wx ? LAYERS.filter(([k, , , , max]) => st.layers.has(k) && max).flatMap(([k, , f, rgb, max]) => st.wx.map((w) => {
        const v = Math.min(1, Math.max(0, (k === 'vis' ? max - w[f] : w[f]) / max));
        return { color: `rgba(${rgb},${(v * 0.35).toFixed(2)})`, geometry: { type: 'Polygon', coordinates: [[[w.lon - 7.5, w.lat - 7.5], [w.lon + 7.5, w.lat - 7.5], [w.lon + 7.5, w.lat + 7.5], [w.lon - 7.5, w.lat + 7.5], [w.lon - 7.5, w.lat - 7.5]]] } };
      })) : [];
      globe.polygonsData(tiles);
      filters.querySelector('summary').textContent = `Filters · ${ds.size} destination${ds.size === 1 ? '' : 's'}`;
    }
    function centre() { const h = st.data && byIcao().get(st.data.location); if (globe && h) globe.pointOfView({ lat: h.lat, lng: h.lon, altitude: 2.2 }, 800); }

    // Top right: aircraft filter. Bottom right: how booking works.
    const filters = el('details', { className: 'bk-filters' }, el('summary', { textContent: 'Filters' }));
    const help = el('details', { className: 'bk-help' }, el('summary', { textContent: 'Booking a flight' }), el('ol', {},
      el('li', { textContent: 'You depart from where you are now: your last arrival or jumpseat.' }),
      el('li', { textContent: 'Pick an arrival: click a marker on the globe, type in the Arrival card, or try a random destination.' }),
      el('li', { textContent: 'Choose a flight from the list and press Book, then plan it in SimBrief.' }),
      el('li', { textContent: 'Somewhere else? Turn on Jumpseat airports and click one to move there without flying.' })),
    el('p', { className: 'bk-muted', textContent: 'Weather overlays show current surface conditions on a coarse world grid, for planning only.' }));
    filters.addEventListener('toggle', () => {
      if (!filters.open || !st.data) return;
      const types = [...new Set(st.data.routes.filter((r) => r.dep === st.data.location).flatMap((r) => r.aircraft.split(',')))].sort();
      const sel = el('select', { ariaLabel: 'Aircraft', onchange: () => { st.aircraft = sel.value; st.dest = null; draw(); } },
        el('option', { value: '', textContent: 'Any aircraft' }), ...types.map((t) => el('option', { value: t, textContent: t, selected: t === st.aircraft })));
      filters.querySelector('select')?.remove(); filters.append(sel);
    });

    function showGlobe() {
      try { localStorage.setItem('bk-globe', '1'); } catch {}
      const start = () => {
        globeBox.querySelector('.bk-consent').remove();
        const canvas = el('div');
        globeBox.prepend(canvas);
        globe = new window.Globe(canvas).globeImageUrl(EARTH).backgroundColor('rgba(0,0,0,0)').atmosphereColor('#7aa2ff').atmosphereAltitude(0.12)
          .htmlLat((x) => x.lat).htmlLng((x) => x.lon).htmlAltitude(0.005)
          .htmlElementVisibilityModifier((e, visible) => { e.style.opacity = visible ? 1 : 0; e.style.pointerEvents = visible && e.tagName === 'BUTTON' ? 'auto' : 'none'; })
          .arcStartLat((x) => x.a.lat).arcStartLng((x) => x.a.lon).arcEndLat((x) => x.b.lat).arcEndLng((x) => x.b.lon).arcAltitudeAutoScale(0.3)
          .pathPoints((x) => x).pathPointLat((p) => p[0]).pathPointLng((p) => p[1]).pathColor((p) => (p.route ? '#f5b42a' : 'rgba(122,162,255,.7)')).pathTransitionDuration(0)
          .polygonGeoJsonGeometry((x) => x.geometry).polygonCapColor((x) => x.color).polygonSideColor(() => 'rgba(0,0,0,0)')
          .polygonStrokeColor(() => false).polygonAltitude(0.004).polygonsTransitionDuration(0)
          .onGlobeReady(centre); // the opening zoom would otherwise undo the first pointOfView
        const fit = () => globe.width(globeBox.clientWidth).height(Math.max(420, globeBox.clientHeight));
        new ResizeObserver(fit).observe(globeBox); fit();
        if (st.data) { drawGlobe(); centre(); }
      };
      if (window.Globe) return start();
      globeBox.querySelector('.bk-consent button').disabled = true;
      document.head.append(el('script', { src: GLOBE, integrity: GLOBE_SRI, crossOrigin: 'anonymous', onload: start, onerror: () => say('The globe could not load. You can still book with the Arrival card.', true) }));
    }
    let remembered = false;
    try { remembered = localStorage.getItem('bk-globe') === '1'; } catch {}
    globeBox.append(filters, help, el('div', { className: 'bk-consent' },
      el('p', { textContent: 'The globe loads its code and earth image from jsdelivr.net, which will see your IP address.' }),
      el('button', { className: 'bk-primary', textContent: 'Show the globe', onclick: showGlobe }),
      el('p', { className: 'bk-muted', textContent: 'You can also book without it: type an airport in the Arrival card.' })));
    if (remembered) showGlobe();
    panel.append(el('p', { className: 'bk-muted', textContent: 'Loading…' }));
    load();
  };

  const auto = document.getElementById('book-globe');
  if (auto) window.bookingGlobe(auto);
})();
