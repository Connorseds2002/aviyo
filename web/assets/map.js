// Live map. The flight list works on its own; the map loads only when the visitor asks for it,
// because loading it sends their IP address to cdnjs and OpenStreetMap (EU privacy law wants consent first).
const LEAFLET = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min'; // also in the Content Security Policy in server.js
// The browser refuses the files if cdnjs ever serves different bytes: this page can see the pilot's own data.
const SRI = { js: 'sha384-NElt3Op+9NBMCYaef5HxeJmU4Xeard/Lku8ek6hoPTvYkQPh3zLIrJP7KiRocsxO',
  css: 'sha384-c6Rcwz4e4CITMbu/NBmnNS8yN2sC3cUElMEMfP3vqqKFp7GOYaaBBCqmaWBjmkjb' };
const lists = { net: document.getElementById('flights-net'), acars: document.getElementById('flights-acars') };
const toggles = { net: document.getElementById('show-net'), acars: document.getElementById('show-acars') };
let layer = null; // Leaflet marker layer, once the map is shown
let flights = [];

document.getElementById('show-map').addEventListener('click', () => {
  const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${LEAFLET}.css`, integrity: SRI.css, crossOrigin: 'anonymous' });
  const js = Object.assign(document.createElement('script'), { src: `${LEAFLET}.js`, integrity: SRI.js, crossOrigin: 'anonymous' });
  js.onload = () => {
    document.getElementById('map').replaceChildren();
    const map = L.map('map').setView([-27, 134], 4);
    // OpenStreetMap's tile policy blocks requests that don't say which site they're for (403 "Access blocked"). The site's
    // referrer-policy (server.js) sends no Referer to other sites, so these tile requests alone send our address, never the page path.
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18, referrerPolicy: 'strict-origin-when-cross-origin',
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
    draw();
  };
  document.head.append(css, js);
});

// Network filter: preselected from the pilot's preferred network (Profile > Preferences).
const netFilter = document.getElementById('net-filter');
// textContent, never innerHTML: callsigns come from public network feeds
const labelOf = (f, source) => `${f.callsign} ${f.dep || '?'} → ${f.arr || '?'} · ${Math.round(f.alt)} ft · ${Math.round(f.gs)} kt · ${source}`;

// Two kinds of flight, each its own list and its own marker: blue rings for QFA callsigns on a network, red dots for pilots
// sending from ACARS. A flight that is both appears in both (a ring with a dot inside it). The tick boxes show or hide each kind.
const KINDS = [
  { id: 'net', has: (f) => !!f.net && (!netFilter?.value || f.net === netFilter.value), source: (f) => f.net, empty: `No ${document.documentElement.dataset.va} callsigns on VATSIM or IVAO right now.`,
    marker: (f) => L.circleMarker([f.lat, f.lon], { radius: 9, color: '#1f6fd1', weight: 3, fill: false }) },
  { id: 'acars', has: (f) => f.acars, source: () => 'ACARS', empty: `Nobody is flying with ${document.documentElement.dataset.va} ACARS right now.`,
    marker: (f) => L.circleMarker([f.lat, f.lon], { radius: 5, color: '#c8102e', fillOpacity: 0.9 }) },
];

function draw() {
  layer?.clearLayers();
  for (const k of KINDS) {
    const list = lists[k.id];
    list.replaceChildren();
    list.hidden = !toggles[k.id].checked;
    document.getElementById(`${k.id}-heading`).hidden = list.hidden;
    if (list.hidden) continue;
    const mine = flights.filter(k.has);
    for (const f of mine) {
      const text = labelOf(f, k.source(f));
      const li = document.createElement('li');
      li.textContent = text;
      list.append(li);
      if (layer) {
        const tip = document.createElement('span');
        tip.textContent = text;
        k.marker(f).bindTooltip(tip).addTo(layer);
      }
    }
    if (!mine.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = k.empty;
      list.append(li);
    }
  }
}
for (const box of Object.values(toggles)) box.addEventListener('change', draw);
netFilter?.addEventListener('change', draw);

async function refresh() {
  try {
    flights = await (await fetch('/api/live')).json();
    draw();
  } catch {
    for (const list of Object.values(lists)) list.replaceChildren(Object.assign(document.createElement('li'), { className: 'muted', textContent: 'Live data unavailable. Retrying…' }));
  }
}
refresh();
setInterval(refresh, 30000);
