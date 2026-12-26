// Looks up a flight number for the leave-time app without exposing the data key.
// GET /?flight=UA123&date=2027-01-15 with "Authorization: Bearer <access code>".
// POST / with {from, apt, term, depart} returns the drive time. The address goes in the body to keep it out of URLs.
import { readTrip, travel } from './travel.js';

const HOST = 'aerodatabox.p.rapidapi.com';
const DAY = 864e5;

const digest = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
async function sameText(a, b) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}

export function parseFlight(s) {
  const m = String(s || '').toUpperCase().replace(/[\s-]/g, '').match(/^([A-Z][A-Z0-9]|[0-9][A-Z])0*([1-9]\d{0,3})$/);
  return m && m[1] + m[2];
}

export function validDate(s, now = Date.now()) {
  if (!/^\d{4}-\d\d-\d\d$/.test(s || '')) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return !isNaN(t) && new Date(t).toISOString().startsWith(s) && t > now - 2 * DAY && t < now + 364 * DAY;
}

// Keep only what the app needs, and drop repeats of the same leg.
export function trim(list) {
  const side = m => ({
    iata: m?.airport?.iata || '', name: m?.airport?.name || '', country: m?.airport?.countryCode || '', tz: m?.airport?.timeZone || '',
    local: m?.scheduledTime?.local || '', utc: m?.scheduledTime?.utc || '', revisedUtc: m?.revisedTime?.utc || '',
    terminal: m?.terminal || '', gate: m?.gate || '',
  });
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map(f => ({ number: f.number || '', status: f.status || '', dep: side(f.departure), arr: side(f.arrival) }))
    .filter(f => {
      const key = f.dep.iata + f.arr.iata + f.dep.local;
      return f.dep.iata && f.dep.local && !seen.has(key) && seen.add(key);
    });
}

// One object handles every paid call, so two phones can't both spend the last lookup.
export class Ledger {
  constructor(state, env) { this.store = state.storage; this.env = env; this.queue = Promise.resolve(); }

  fetch(req) {
    const run = this.queue.then(async () => (req.method === 'POST' ? this.travel(await req.json()) : this.lookup(new URL(req.url))));
    this.queue = run.catch(() => {});
    return run;
  }

  // A daily count keeps this under the provider's free monthly allowance.
  async spend() {
    const now = Date.now(), today = Math.floor(now / DAY), max = Number(this.env.MAX_TRAVEL_CALLS_31_DAYS) || 2000;
    const days = Object.fromEntries(Object.entries((await this.store.get('travel')) || {}).filter(([d]) => d > today - 31));
    if (Object.values(days).reduce((a, b) => a + b, 0) >= max) throw Object.assign(Error(), { error: 'travellimit', status: 429 });
    days[today] = (days[today] || 0) + 1;
    await this.store.put('travel', days);
  }

  async travel(trip) {
    try { return Response.json(await travel(this.env, this.store, () => this.spend(), trip)); } catch (e) {
      if (!e.error) console.log('travel failed', e.name);
      return Response.json({ error: e.error || 'provider' }, { status: e.status || 502 });
    }
  }

  async lookup(url) {
    const flight = url.searchParams.get('flight'), date = url.searchParams.get('date'), now = Date.now(), key = `r:${flight}:${date}`;
    // Details change close to departure, so remember near flights only briefly.
    const near = Date.parse(date + 'T00:00:00Z') < now + 2 * DAY;
    const hit = await this.store.get(key);
    if (hit && now - hit.at < (near ? 6e5 : DAY / 2)) return Response.json({ flights: hit.flights, checked: hit.at });

    const max = Number(this.env.MAX_LOOKUPS_31_DAYS) || 95;
    const spent = ((await this.store.get('spent')) || []).filter(t => t > now - 31 * DAY);
    if (spent.length >= max) return Response.json({ error: 'limit' }, { status: 429 });
    spent.push(now); // counted before the call, so a failure can never undercount
    await this.store.put('spent', spent);

    let r;
    try {
      r = await fetch(`https://${HOST}/flights/number/${flight}/${date}?dateLocalRole=Departure&withAircraftImage=false&withLocation=false`,
        { headers: { 'X-RapidAPI-Key': this.env.RAPIDAPI_KEY, 'X-RapidAPI-Host': HOST }, signal: AbortSignal.timeout(15000) });
    } catch { return Response.json({ error: 'provider' }, { status: 502 }); }
    let flights = [];
    if (r.status === 200) {
      try { flights = trim(await r.json()); } catch { return Response.json({ error: 'provider' }, { status: 502 }); }
    } else if (r.status !== 204 && r.status !== 404) {
      console.log('provider status', r.status);
      const error = r.status === 429 ? 'limit' : r.status === 401 || r.status === 403 ? 'key' : 'provider';
      return Response.json({ error }, { status: r.status === 429 ? 429 : 502 });
    }
    const old = await this.store.list({ prefix: 'r:' });
    for (const [k, v] of old) if (now - v.at > DAY) await this.store.delete(k);
    await this.store.put(key, { at: now, flights });
    return Response.json({ flights, checked: now });
  }
}

export default {
  async fetch(req, env) {
    const cors = {
      'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN, 'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Max-Age': '86400', 'Cache-Control': 'no-store', Vary: 'Origin',
    };
    const reply = (body, status) => Response.json(body, { status, headers: cors });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET' && req.method !== 'POST') return reply({ error: 'method' }, 405);
    if (!env.RAPIDAPI_KEY || (env.ACCESS_CODE || '').length < 12) return reply({ error: 'setup' }, 503);
    const code = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
    let given = '';
    try { given = decodeURIComponent(code); } catch { /* treated as a wrong code */ }
    if (!(await sameText(given, env.ACCESS_CODE))) return reply({ error: 'code' }, 401);
    const ledger = env.LEDGER.get(env.LEDGER.idFromName('main')), send = r => new Response(r.body, { status: r.status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'POST') {
      if (!env.TOMTOM_KEY) return reply({ error: 'travelsetup' }, 503);
      let trip = null;
      try { trip = readTrip(JSON.parse((await req.text()).slice(0, 2000))); } catch { /* answered below */ }
      if (!trip) return reply({ error: 'input' }, 400);
      return send(await ledger.fetch('https://ledger/', { method: 'POST', body: JSON.stringify(trip) }));
    }
    const q = new URL(req.url).searchParams, flight = parseFlight(q.get('flight')), date = q.get('date');
    if (!flight || !validDate(date)) return reply({ error: 'input' }, 400);
    return send(await ledger.fetch(`https://ledger/?flight=${flight}&date=${date}`));
  },
};
