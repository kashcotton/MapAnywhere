// Cloudflare Worker: serves the site, plus a cache for OpenStreetMap data.
//
//   GET /api/osm/{z}/{x}/{y}   map data for one web-mercator tile (z 13-17), Overpass JSON
//     200  the data (X-Cache: HIT or MISS)
//     413  tile too heavy for Overpass; ask for its four children instead
//     502  every Overpass server failed
//
// Responses are kept in Cloudflare's cache for 30 days. Any server that follows the same
// contract can replace this one (set VITE_OSM_CACHE_URL when building the site).
import { osmQuery, bboxFilter } from '../src/data/osm.js';

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
const MAX_AGE = 30 * 24 * 3600;
const VERSION = 'v1';
const UA = 'MapAnywhere tile cache (+https://github.com/kashcotton/MapAnywhere)';

// mirrors that time out are skipped for a while (per Worker instance)
const down = new Map();

const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
const tileLat = (y, z) => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / 2 ** z));

function json(status, body, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store', ...extra },
  });
}

// Overpass puts its "remark" (a sign the answer was cut short) at the end of the JSON,
// so only the tail of the body needs checking.
function tailRemark(bytes) {
  const tail = new TextDecoder().decode(bytes.subarray(Math.max(0, bytes.length - 4096)));
  const m = tail.match(/"remark"\s*:\s*"([^"]*)"/);
  return m ? m[1] : '';
}

// The Worker gives up quickly when Overpass is busy: the browser then asks Overpass itself,
// from its own address with its own rate limit, which is faster than queueing here.
async function fromOverpass(z, x, y) {
  const box = { s: tileLat(y + 1, z), n: tileLat(y, z), w: tileLon(x, z), e: tileLon(x + 1, z) };
  const body = 'data=' + encodeURIComponent(osmQuery(bboxFilter(box)));
  const started = Date.now();
  const now = Date.now();
  const order = OVERPASS.filter((u) => !(down.get(u) > now));
  let last = 'no server answered';
  for (const url of order.length ? order : OVERPASS.slice(0, 1)) {
    const left = 100000 - (Date.now() - started);
    if (left < 15000) break;
    const host = new URL(url).host;
    try {
      const res = await fetch(url, {
        method: 'POST',
        body,
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA },
        signal: AbortSignal.timeout(Math.min(80000, left)),
      });
      if (!res.ok) { last = `${host} answered ${res.status}`; continue; }
      const bytes = new Uint8Array(await res.arrayBuffer());
      // only a complete answer cut short by Overpass itself means "too heavy"
      if (/runtime error|out of memory|timed out|timeout/i.test(tailRemark(bytes))) return { tooBig: true };
      down.delete(url);
      return { bytes };
    } catch (e) {
      if (e.name === 'TimeoutError') down.set(url, Date.now() + 10 * 60 * 1000);
      last = `${host}: ${e.message}`;
    }
  }
  return { error: last };
}

async function osmTile(request, ctx, z, x, y) {
  if (z < 13 || z > 17 || x >= 2 ** z || y >= 2 ** z) return json(400, { error: 'tile out of range' });
  const cache = caches.default;
  const key = new Request(`https://osm-cache.mapanywhere/${VERSION}/${z}/${x}/${y}.json`);
  const hit = await cache.match(key);
  if (hit) {
    const res = new Response(hit.body, hit);
    res.headers.set('x-cache', 'HIT');
    return res;
  }
  const r = await fromOverpass(z, x, y);
  if (r.tooBig) return json(413, { error: 'too_big' });
  if (r.error) return json(502, { error: r.error });
  const headers = {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'cache-control': `public, max-age=${MAX_AGE}`,
  };
  ctx.waitUntil(cache.put(key, new Response(r.bytes, { headers })));
  return new Response(r.bytes, { headers: { ...headers, 'x-cache': 'MISS' } });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/api\/osm\/(\d+)\/(\d+)\/(\d+)\/?$/);
    if (m) {
      if (request.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET' } });
      if (request.method !== 'GET') return json(405, { error: 'GET only' });
      return osmTile(request, ctx, +m[1], +m[2], +m[3]);
    }
    if (url.pathname.startsWith('/api/')) return json(404, { error: 'not found' });
    return env.ASSETS.fetch(request);
  },
};
