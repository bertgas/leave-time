import test from 'node:test';
import assert from 'node:assert/strict';
import { nearest } from '../src/airports.js';
import { parseReg, readPosition } from '../src/plane.js';
import worker, { Ledger, parseFlight, validDate, trim } from '../src/index.js';

const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
const leg = (from, to, time) => ({
  number: 'ZZ 123', status: 'Expected',
  departure: { airport: { iata: from, countryCode: 'US', timeZone: 'America/New_York' }, scheduledTime: { local: `${day} ${time}-05:00`, utc: `${day} 15:00Z` }, terminal: 'B' },
  arrival: { airport: { iata: to, countryCode: 'US' } },
});

function setup(vars = {}, provider = () => Response.json([leg('AAA', 'BBB', '10:00')])) {
  const map = new Map(), calls = [];
  const storage = {
    get: async k => structuredClone(map.get(k)), put: async (k, v) => void map.set(k, structuredClone(v)), delete: async k => map.delete(k),
    list: async ({ prefix }) => new Map([...map].filter(([k]) => k.startsWith(prefix))),
  };
  const env = { ALLOWED_ORIGIN: 'https://app.example', MAX_LOOKUPS_31_DAYS: '2', RAPIDAPI_KEY: 'k', ACCESS_CODE: 'long enough code', ...vars };
  const ledger = new Ledger({ storage }, env);
  env.LEDGER = { idFromName: n => n, get: () => ({ fetch: (u, o) => ledger.fetch(new Request(u, o)) }) };
  globalThis.fetch = async (url, o) => { calls.push({ url: String(url), o }); return provider(String(url)); };
  const ask = (flight, code = 'long enough code', date = day) =>
    worker.fetch(new Request(`https://x/?flight=${flight}&date=${date}`, { headers: { Authorization: 'Bearer ' + encodeURIComponent(code) } }), env);
  const drive = (body = {}, code = 'long enough code') => worker.fetch(new Request('https://x/', { method: 'POST', headers: { Authorization: 'Bearer ' + encodeURIComponent(code) },
    body: JSON.stringify({ from: '1 Main St', apt: 'LGA', term: 'B', depart: Date.now() + 864e5, ...body }) }), env);
  const plane = (reg, extra = '', code = 'long enough code') => worker.fetch(new Request(`https://x/?plane=${reg}&date=${day}${extra}`, { headers: { Authorization: 'Bearer ' + encodeURIComponent(code) } }), env);
  return { ask, calls, env, drive, map, plane };
}

test('parses flight numbers', () => {
  assert.equal(parseFlight('ua 0123'), 'UA123');
  assert.equal(parseFlight('B6-7'), 'B67');
  for (const bad of ['', '123', 'UA', 'UA0', 'UA12345', 'UA1/../x']) assert.equal(parseFlight(bad), null);
});

test('accepts only real dates in range', () => {
  assert.ok(validDate(day));
  for (const bad of [null, '2026-02-31', '2020-01-01', '2099-01-01', 'x']) assert.equal(validDate(bad), false);
});

test('keeps separate legs and drops repeats', () => {
  assert.equal(trim([leg('AAA', 'BBB', '10:00'), leg('AAA', 'BBB', '10:00'), leg('BBB', 'CCC', '13:00')]).length, 2);
  assert.deepEqual(trim(null), []);
});

test('needs the right code, and a wrong one never calls the provider', async () => {
  const { ask, calls } = setup();
  assert.equal((await ask('ZZ123', 'wrong')).status, 401);
  assert.equal(calls.length, 0);
  const r = await ask('ZZ123');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'https://app.example');
  assert.equal((await r.json()).flights[0].dep.terminal, 'B');
  assert.equal(calls[0].o.headers['X-RapidAPI-Key'], 'k');
});

test('refuses to run with a short code', async () => {
  assert.equal((await setup({ ACCESS_CODE: 'short' }).ask('ZZ123', 'short')).status, 503);
});

test('repeats come from memory, and the cap holds when calls arrive together', async () => {
  const { ask, calls } = setup();
  await ask('ZZ123'); await ask('ZZ123');
  assert.equal(calls.length, 1);
  const s = (await Promise.all(['ZZ1', 'ZZ2', 'ZZ3'].map(f => ask(f)))).map(r => r.status).sort();
  assert.deepEqual(s, [200, 429, 429]);
  assert.equal(calls.length, 2);
});

test('no match is an empty list; provider trouble is an error', async () => {
  assert.deepEqual((await (await setup({}, () => new Response(null, { status: 204 })).ask('ZZ1')).json()).flights, []);
  assert.equal((await (await setup({}, () => new Response('', { status: 403 })).ask('ZZ1')).json()).error, 'key');
  assert.equal((await setup({}, () => { throw Error('x'); }).ask('ZZ1')).status, 502);
});

const tomtom = (over = {}) => url => {
  if (url.includes('/geocode/')) return over.geocode?.() || Response.json({ results: [{ type: 'Point Address', position: { lat: 40.7, lon: -73.9 }, address: { freeformAddress: '1 Main St, Queens, NY' }, matchConfidence: { score: 1 } }] });
  if (url.includes('/poiSearch/')) return over.poi?.() || Response.json({ results: [{ poi: { name: 'LGA Terminal B Parking' }, position: { lat: 1, lon: 1 } }, { poi: { name: 'LaGuardia Airport Terminal B' }, position: { lat: 40.77, lon: -73.87 }, entryPoints: [{ type: 'main', position: { lat: 40.771, lon: -73.871 } }] }] });
  return over.route?.() || Response.json({ routes: [{ summary: { travelTimeInSeconds: 1801 } }] });
};

test('drive time uses the entrance and the leave time, and remembers places', async () => {
  const { drive, calls } = setup({ TOMTOM_KEY: 'tk' }, tomtom());
  const depart = Date.now() + 864e5, r = await drive({ depart }), j = await r.json();
  assert.equal(r.status, 200);
  assert.deepEqual([j.minutes, j.from, j.to, j.rough, j.depart], [31, '1 Main St, Queens, NY', 'LaGuardia Airport Terminal B', false, depart]);
  const u = new URL(calls[2].url);
  assert.ok(u.pathname.includes('/40.7,-73.9:40.771,-73.871/json'));
  assert.equal(Date.parse(u.searchParams.get('departAt')), Math.floor(depart / 1000) * 1000);
  await drive({ depart });
  assert.equal(calls.length, 4);
  await drive({ depart: Date.now() - 1e6 });
  assert.equal(new URL(calls[4].url).searchParams.get('departAt'), 'now');
});

test('drive time needs the code, a key, and valid input', async () => {
  const { drive, calls } = setup({ TOMTOM_KEY: 'tk' }, tomtom());
  assert.equal((await drive({}, 'wrong')).status, 401);
  for (const bad of [{ from: '' }, { apt: 'QQQ' }, { apt: '../' }, { depart: 'x' }, { depart: 9e15 }]) assert.equal((await drive(bad)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await (await setup().drive()).json()).error, 'travelsetup');
});

test('drive time failures are told apart, and an airport search failure is survivable', async () => {
  const err = async over => (await (await setup({ TOMTOM_KEY: 'tk' }, tomtom(over)).drive()).json());
  assert.equal((await err({ geocode: () => Response.json({ results: [] }) })).error, 'address');
  assert.equal((await err({ route: () => new Response('', { status: 403 }) })).error, 'travelkey');
  assert.equal((await err({ route: () => new Response('', { status: 400 }) })).error, 'route');
  assert.equal((await err({ poi: () => new Response('', { status: 500 }) })).to, 'LGA airport');
  assert.equal((await err({ geocode: () => Response.json({ results: [{ type: 'Street', position: { lat: 40, lon: -73 }, address: {} }] }) })).rough, true);
});

test('drive calls stop at the cap, and flight lookups keep working', async () => {
  const { drive, ask, calls } = setup({ TOMTOM_KEY: 'tk', MAX_TRAVEL_CALLS_31_DAYS: '3' }, u => (u.includes('tomtom') ? tomtom()(u) : Response.json([leg('AAA', 'BBB', '10:00')])));
  assert.equal((await drive()).status, 200);
  assert.equal((await (await drive()).json()).error, 'travellimit');
  assert.equal(calls.length, 3);
  assert.equal((await ask('ZZ123')).status, 200);
});

test('a phone position skips the address search and is never stored', async () => {
  const { drive, calls, map } = setup({ TOMTOM_KEY: 'tk' }, tomtom());
  const j = await (await drive({ from: undefined, at: { lat: 40.1234, lon: -73.5 } })).json();
  assert.deepEqual([j.minutes, j.from], [31, 'your current location']);
  assert.ok(calls.at(-1).url.includes('/40.1234,-73.5:') && !calls.some(c => c.url.includes('/geocode/')));
  assert.ok(!JSON.stringify([...map]).includes('40.1234'));
  for (const at of [{ lat: 91, lon: 0 }, { lat: '1', lon: 2 }, {}, 'x']) assert.equal((await drive({ at })).status, 400);
});

const seen = (over = {}) => ({ ac: [{ r: 'N730YX', flight: 'RPA3420 ', lat: 40.22905, lon: -74.9375, alt_baro: 8775, gs: 316.9, track: 43.2, seen_pos: 0.4, ...over }] });

test('reads positions, ground, stale fixes and missing planes', () => {
  assert.deepEqual([parseReg('n730yx'), parseReg('G-KELS'), parseReg('../x'), parseReg('')], ['N730YX', 'G-KELS', null, null]);
  const p = readPosition(seen(), 'N730YX', 1e6);
  assert.deepEqual([p.feet, p.ground, p.callsign, p.at], [8775, false, 'RPA3420', 999600]);
  assert.equal(p.near.code, 'TTN');
  assert.equal(readPosition(seen({ alt_baro: 'ground' }), 'N730YX', 1e6).ground, true);
  assert.equal(readPosition(seen({ lat: undefined, lastPosition: { lat: 1, lon: 2, seen_pos: 600 } }), 'N730YX', 1e6).at, 4e5);
  assert.equal(readPosition(seen({ r: 'N1' }), 'N730YX', 1e6), null);
  assert.equal(readPosition({ ac: [] }, 'N730YX', 1e6), null);
  assert.deepEqual(nearest(40.64, -73.78), { code: 'JFK', miles: 0, dir: nearest(40.64, -73.78).dir });
  assert.equal(nearest(41.1, -73.78).code, 'HPN');
});

test('plane lookup: free position, one paid flight list, fallback source', async () => {
  const own = { ...leg('EWR', 'MYR', '15:16'), aircraft: { reg: 'N730YX' } };
  let lol = () => Response.json(seen());
  const { plane, ask, calls } = setup({ MAX_LOOKUPS_31_DAYS: '1' }, u => (u.includes('adsb.lol') ? lol() : u.includes('adsb.fi') ? Response.json(seen({ gs: 1 })) : Response.json([own])));
  assert.equal((await plane('N730YX', '', 'wrong')).status, 401);
  assert.equal((await plane('..')).status, 400);
  assert.equal(calls.length, 0);
  const j = await (await plane('N730YX')).json();
  assert.deepEqual([j.where.source, j.flights[0].reg, j.error, j.tracking], ['adsb.lol', 'N730YX', '', true]);
  assert.ok(calls.some(c => c.url.includes(`/flights/reg/N730YX/${day}`)));
  await plane('N730YX');
  assert.equal(calls.length, 2);
  assert.equal((await ask('ZZ1')).status, 429);
  lol = () => new Response('', { status: 500 });
  const k = await (await plane('N1AB')).json();
  assert.deepEqual([k.where, k.tracking, k.flights, k.error], [null, true, null, 'limit']);
});
