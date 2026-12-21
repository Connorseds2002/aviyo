// FIR codes -> a centre point, for Admin > Airspaces (type the FIR code, the centre is filled in).
// The centres come from the VATSpy data project (VATSIM, github.com/vatsimnetwork/vatspy-data-project, Boundaries.geojson): each area has an
// id and a label point. It is VATSIM's own map, so some regions are split differently from the ICAO FIRs (Australia is in sectors,
// e.g. YBAR, not YBBB or YMMM): a code it doesn't have is refused, and staff enter the latitude and longitude instead.
// Downloaded when first needed and kept for a day.
import { VA_NAME } from './brand.js';
import { bad, HttpError } from './lib.js';

const URL = 'https://raw.githubusercontent.com/vatsimnetwork/vatspy-data-project/master/Boundaries.geojson';
const KEEP_MS = 24 * 3600e3;
let cache = null; // { at, centres: Map(id -> { lat, lon }) }

// geojson -> Map(id -> { lat, lon }). An id used by several areas (e.g. a main and an oceanic part) keeps the first.
export function centresOf(geojson) {
  const centres = new Map();
  for (const f of geojson.features ?? []) {
    const { id, label_lat: lat, label_lon: lon } = f.properties ?? {};
    if (id && !centres.has(id) && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) centres.set(id, { lat: Number(lat), lon: Number(lon) });
  }
  return centres;
}

// { lat, lon } of an FIR code, or a message for the staff member. fetchImpl: fetch, unless a test replaces it.
export async function firCentre(code, fetchImpl = fetch) {
  if (!cache || Date.now() - cache.at > KEEP_MS) {
    let res;
    try { res = await fetchImpl(URL, { headers: { 'user-agent': `${VA_NAME}-crew-centre` }, signal: AbortSignal.timeout(30e3) }); } catch { res = null; }
    if (!res?.ok) throw new HttpError(502, 'Could not look up FIRs right now. Try again, or enter the centre latitude and longitude.');
    cache = { at: Date.now(), centres: centresOf(await res.json()) };
  }
  return cache.centres.get(String(code).trim().toUpperCase())
    ?? bad(`FIR ${code} isn't in the VATSpy data (it splits some regions, e.g. Australia, into sectors). Enter the centre latitude and longitude instead.`);
}

export const resetFirCache = () => { cache = null; }; // for tests
