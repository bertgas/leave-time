// Drive time with traffic from an address to an airport, using TomTom.
import { airport } from './airports.js';

const API = 'https://api.tomtom.com';
const DAY = 864e5;
const fail = (error, status = 502) => Object.assign(Error(error), { error, status });

export function readTrip(b, now = Date.now()) {
  const from = String(b?.from || '').replace(/\s+/g, ' ').trim(), term = String(b?.term || '').replace(/[^\w ]/g, '').trim().slice(0, 12);
  const apt = String(b?.apt || '').toUpperCase(), depart = Number(b?.depart);
  const lat = b?.at?.lat, lon = b?.at?.lon, at = Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && typeof lat === 'number' && typeof lon === 'number' ? { lat, lon } : null;
  if (b?.at ? !at : from.length < 5 || from.length > 200) return null;
  if (!airport(apt) || !(depart < now + 364 * DAY)) return null;
  return at ? { at, apt, term, depart } : { from, apt, term, depart };
}

async function call(env, spend, path, params) {
  await spend();
  let r;
  try {
    r = await fetch(`${API}${path}?${new URLSearchParams({ ...params, key: env.TOMTOM_KEY })}`, { signal: AbortSignal.timeout(12000) });
  } catch { throw fail('provider'); }
  if (!r.ok) {
    console.log('travel provider status', r.status);
    throw fail(r.status === 401 || r.status === 403 ? 'travelkey' : r.status === 429 ? 'travellimit' : r.status === 400 ? 'route' : 'provider');
  }
  try { return await r.json(); } catch { throw fail('provider'); }
}

async function remember(store, key, now, make) {
  const hit = await store.get(key);
  if (hit && now - hit.at < DAY) return hit.v;
  const v = await make();
  for (const [k, x] of await store.list({ prefix: 'g:' })) if (now - x.at > DAY) await store.delete(k);
  await store.put(key, { at: now, v });
  return v;
}

const spot = p => (Number.isFinite(p?.lat) && Number.isFinite(p?.lon) ? { lat: p.lat, lon: p.lon } : null);

// An address without a town is matched near the airport, within a long drive of it.
async function start(env, spend, from, near) {
  const j = await call(env, spend, `/search/2/geocode/${encodeURIComponent(from)}.json`, { limit: '1', lat: near.lat, lon: near.lon, radius: '300000' });
  const r = j.results?.[0], at = spot(r?.position);
  if (!at) throw fail('address', 404);
  const exact = r.type === 'Point Address' || r.type === 'Address Range';
  return { ...at, name: String(r.address?.freeformAddress || '').slice(0, 160), rough: (/^\d/.test(from) && !exact) || r.matchConfidence?.score < 0.6 };
}

// Use the terminal's or airport's own entrance when TomTom has one near the airport, or else the airport's center.
async function finish(env, spend, apt, term, center) {
  try {
    const q = `${apt} airport${term ? ' terminal ' + term : ''}`;
    const j = await call(env, spend, `/search/2/poiSearch/${encodeURIComponent(q)}.json`, { limit: '10', lat: center.lat, lon: center.lon, radius: '5000' });
    const r = (j.results || []).find(x => /airport|terminal/i.test(x.poi?.name) && !/park|rent|hotel|inn\b|suites|cargo|shuttle|station|gas|lounge/i.test(x.poi.name));
    const at = r && (spot(r.entryPoints?.find(e => e.type === 'main')?.position) || spot(r.position));
    if (at) return { ...at, name: String(r.poi.name).slice(0, 80) };
  } catch (e) { if (e.error !== 'provider' && e.error !== 'route') throw e; }
  return { ...center, name: `${apt} airport` };
}

export async function travel(env, store, spend, trip, now = Date.now()) {
  const center = airport(trip.apt);
  // A phone's position is used once and never stored.
  const a = trip.at ? { ...trip.at, name: 'your current location', rough: false } : await remember(store, `g:a:${trip.from.toLowerCase()}|${trip.apt}`, now, () => start(env, spend, trip.from, center));
  const b = await remember(store, `g:b:${trip.apt}:${trip.term.toLowerCase()}`, now, () => finish(env, spend, trip.apt, trip.term, center));
  const later = trip.depart > now + 12e4;
  const j = await call(env, spend, `/routing/1/calculateRoute/${a.lat},${a.lon}:${b.lat},${b.lon}/json`,
    { traffic: 'true', travelMode: 'car', routeType: 'fastest', routeRepresentation: 'summaryOnly', departAt: later ? new Date(trip.depart).toISOString().slice(0, 19) + 'Z' : 'now' });
  const sec = j.routes?.[0]?.summary?.travelTimeInSeconds;
  if (!(sec >= 0)) throw fail('route');
  return { minutes: Math.max(1, Math.ceil(sec / 60)), from: a.name, rough: a.rough, to: b.name, depart: later ? trip.depart : now, checked: now };
}
