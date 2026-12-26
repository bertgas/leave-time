// Where an aircraft is now, from volunteer-run public receivers. Both sources return the same format.
import { nearest } from './airports.js';

const SOURCES = [
  { name: 'adsb.lol', link: 'https://www.adsb.lol/', url: reg => `https://api.adsb.lol/v2/reg/${reg}` },
  { name: 'adsb.fi', link: 'https://adsb.fi/', url: reg => `https://opendata.adsb.fi/api/v2/registration/${reg}` },
];

export const parseReg = s => String(s || '').toUpperCase().match(/^[A-Z0-9](?:-?[A-Z0-9]){1,7}$/)?.[0] || null;

const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export function readPosition(body, reg, now) {
  const same = x => String(x || '').replace(/-/g, '').toUpperCase() === reg.replace(/-/g, '');
  const a = (body?.ac || body?.aircraft || []).find(x => same(x.r));
  const fix = a && (num(a.lat) !== null ? a : a.lastPosition);
  if (!fix || num(fix.lat) === null || num(fix.lon) === null) return null;
  const ground = a.alt_baro === 'ground';
  return {
    lat: fix.lat, lon: fix.lon, at: Math.round(now - (num(fix.seen_pos) ?? 0) * 1000), ground, feet: ground ? 0 : num(a.alt_baro),
    knots: num(a.gs), track: num(a.track), callsign: String(a.flight || '').trim().slice(0, 8), near: nearest(fix.lat, fix.lon),
  };
}

export async function position(reg, now = Date.now()) {
  let answered = false;
  for (const s of SOURCES) {
    try {
      const r = await fetch(s.url(encodeURIComponent(reg)), { headers: { 'User-Agent': 'leave-time-lookup' }, signal: AbortSignal.timeout(7000) });
      if (!r.ok) { console.log('position status', s.name, r.status); continue; }
      const p = readPosition(await r.json(), reg, now);
      answered = true;
      if (p) return { ...p, source: s.name, link: s.link };
    } catch (e) { console.log('position failed', s.name, e.name); }
  }
  return answered ? null : undefined; // null: no signal. undefined: neither source answered.
}
