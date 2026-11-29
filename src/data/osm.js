const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export const bboxFilter = (b) => `(${b.s},${b.w},${b.n},${b.e})`;
export const corridorFilter = (latlngs, radius) =>
  `(around:${Math.round(radius)},${latlngs.map(([a, o]) => `${a.toFixed(6)},${o.toFixed(6)}`).join(',')})`;

export function osmQuery(f, timeout = 90) {
  return `[out:json][timeout:${timeout}];
(
  way["highway"]${f};
  way["building"]${f};
  relation["building"]${f};
  way["natural"~"^(wood|water|scrub|sand|beach|bare_rock|scree|grassland|heath|wetland)$"]${f};
  relation["natural"~"^(wood|water)$"]${f};
  way["landuse"~"^(forest|grass|meadow|farmland|orchard|vineyard|residential|commercial|industrial|retail|quarry|recreation_ground|cemetery|village_green|reservoir|basin)$"]${f};
  relation["landuse"~"^(forest|reservoir|farmland|meadow|grass)$"]${f};
  way["leisure"~"^(park|pitch|golf_course|garden)$"]${f};
  way["waterway"~"^(riverbank|river|stream|canal)$"]${f};
  way["amenity"="parking"]${f};
  way["railway"="rail"]${f};
  way["barrier"~"^(wall|guard_rail|retaining_wall|fence|hedge)$"]${f};
  way["power"~"^(line|minor_line)$"]${f};
  node["natural"="tree"]${f};
  node["highway"~"^(street_lamp|traffic_signals|stop|crossing)$"]${f};
);
out geom qt;`;
}

class TooBig extends Error {}
const BAD_REMARK = /runtime error|out of memory|timed out|timeout/i;
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
});

// Servers that recently timed out are skipped for a while, so one dead mirror can't
// cost minutes on every request.
const down = new Map();
const DOWN_FOR = 10 * 60 * 1000;
function serverOrder() {
  const now = Date.now();
  const up = ENDPOINTS.filter((u) => !(down.get(u) > now));
  return up.length ? up : ENDPOINTS.slice();
}

// One request with failover. "Busy" (429) means wait and ask the same server again,
// since the main server is usually the only healthy one. Throws TooBig when the server
// says the area is too heavy, so the caller can split it instead of retrying.
async function fetchPart(filter, { signal, fetchImpl = fetch, timeoutMs = 75000, backoff = [0, 4000, 12000], deadlineMs = 300000, busyWaits = [3000, 6000, 12000, 0], onWait = () => {} } = {}) {
  const q = osmQuery(filter);
  const started = Date.now();
  let lastErr;
  for (const wait of backoff) {
    if (wait) await sleep(wait, signal);
    for (const url of serverOrder()) {
      if (Date.now() - started > deadlineMs) throw lastErr || new Error('map data servers took too long');
      const host = new URL(url).host;
      for (let busy = 0; busy < 4; busy++) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(new Error(`timed out at ${host}`)), timeoutMs);
        const onAbort = () => ctl.abort(signal.reason);
        signal?.addEventListener('abort', onAbort, { once: true });
        onWait(host);
        try {
          const res = await fetchImpl(url, {
            method: 'POST',
            body: 'data=' + encodeURIComponent(q),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            signal: ctl.signal,
          });
          // 429 / 503 / 504 all mean "too many people right now": wait, ask again
          if (res.status === 429 || res.status === 503 || res.status === 504) {
            lastErr = new Error(`${host} is busy`);
            await sleep(busyWaits[busy], signal);
            continue;
          }
          if (!res.ok) throw new Error(`${host} answered ${res.status}`);
          const json = await res.json();
          // a "remark" means the server stopped early; the elements are incomplete
          if (json.remark && BAD_REMARK.test(json.remark)) throw new TooBig(`${host}: ${json.remark.trim()}`);
          if (!Array.isArray(json.elements)) throw new Error(`${host} sent an unexpected answer`);
          down.delete(url);
          return json.elements;
        } catch (e) {
          if (signal?.aborted) throw signal.reason ?? e;
          if (e instanceof TooBig) throw e;
          const timedOut = ctl.signal.aborted && ctl.signal.reason instanceof Error;
          lastErr = timedOut ? ctl.signal.reason : e;
          // only a server that never answers is written off; a refused or blocked request
          // (which is how a busy server's error page often looks to a browser) gets retried
          if (timedOut) { down.set(url, Date.now() + DOWN_FOR); break; }
          if (busy < busyWaits.length - 1) { await sleep(busyWaits[busy], signal); continue; }
          break;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        }
      }
    }
  }
  throw lastErr || new Error('no map data server answered');
}

const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
const tileLat = (y, z) => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI - (2 * Math.PI * y) / 2 ** z));
export const tileBBox = ([z, x, y]) => ({ s: tileLat(y + 1, z), n: tileLat(y, z), w: tileLon(x, z), e: tileLon(x + 1, z) });

// Ask the tile cache first. Returns elements, throws TooBig, or returns null to mean
// "no usable cache, go to Overpass directly".
async function fromCache(base, [z, x, y], { signal, fetchImpl }) {
  let res;
  try {
    res = await fetchImpl(`${base}/${z}/${x}/${y}`, { signal });
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
  if (res.status === 413) throw new TooBig('tile too heavy');
  const type = res.headers?.get?.('content-type') || '';
  // any failure: stop using the cache for this build, so each tile doesn't wait on it again
  if (!res.ok || !type.includes('json')) return { off: true };
  try {
    const json = await res.json();
    if (Array.isArray(json.elements) && !BAD_REMARK.test(json.remark || '')) return { elements: json.elements };
  } catch { /* fall through to Overpass */ }
  return null;
}

function splitBox(b) {
  const mlat = (b.s + b.n) / 2, mlon = (b.w + b.e) / 2;
  return [
    { s: b.s, w: b.w, n: mlat, e: mlon }, { s: b.s, w: mlon, n: mlat, e: b.e },
    { s: mlat, w: b.w, n: b.n, e: mlon }, { s: mlat, w: mlon, n: b.n, e: b.e },
  ];
}

/** Cut a lat/lon box into roughly `sizeM` meter tiles. */
export function tileBox(b, sizeM = 2500) {
  const latM = 111132, lonM = 111320 * Math.cos(((b.s + b.n) / 2) * Math.PI / 180);
  const ny = Math.max(1, Math.ceil(((b.n - b.s) * latM) / sizeM));
  const nx = Math.max(1, Math.ceil(((b.e - b.w) * lonM) / sizeM));
  const out = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    out.push({
      s: b.s + ((b.n - b.s) * j) / ny, n: b.s + ((b.n - b.s) * (j + 1)) / ny,
      w: b.w + ((b.e - b.w) * i) / nx, e: b.w + ((b.e - b.w) * (i + 1)) / nx,
    });
  }
  return out;
}

/** Cut a route ([lat, lon] points) into overlapping pieces of about `sizeM` meters. */
export function routePieces(latlngs, sizeM = 6000) {
  const out = [];
  let cur = [latlngs[0]], len = 0;
  for (let k = 1; k < latlngs.length; k++) {
    const [a, b] = [latlngs[k - 1], latlngs[k]];
    len += Math.hypot((b[0] - a[0]) * 111132, (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));
    cur.push(b);
    if (len >= sizeM || cur.length >= 120) { out.push(cur); cur = [b]; len = 0; }
  }
  if (cur.length > 1 || !out.length) out.push(cur);
  return out;
}

/**
 * Download OSM data for a list of parts ({ box } or { line, radius }), two at a time.
 * Parts that are too heavy are split and retried. Results are merged without duplicates.
 */
export async function fetchOSM(parts, { signal, onStatus = () => {}, fetchImpl = fetch, backoff, busyWaits, timeoutMs, maxDepth = 4, cacheUrl = null } = {}) {
  let cacheOff = !cacheUrl;
  const queue = parts.map((p) => ({ ...p, depth: 0 }));
  const seen = new Map();
  let done = 0, total = queue.length, failure = null, waitingOn = '', since = Date.now();
  const status = () => {
    const secs = Math.round((Date.now() - since) / 1000);
    const wait = waitingOn && secs >= 5 ? ` (waiting on ${waitingOn}, ${secs} s)` : '';
    onStatus(`${done}/${total} parts${wait}`);
  };
  const ticker = setInterval(status, 1000);
  const onWait = (host) => { if (host !== waitingOn) { waitingOn = host; since = Date.now(); } };
  status();
  const worker = async () => {
    while (queue.length && !failure) {
      const part = queue.shift();
      try {
        let elements = null;
        if (part.tile && !cacheOff) {
          const c = await fromCache(cacheUrl, part.tile, { signal, fetchImpl });
          if (c?.off) cacheOff = true;
          elements = c?.elements || null;
        }
        if (!elements) {
          const filter = part.tile ? bboxFilter(tileBBox(part.tile)) : part.box ? bboxFilter(part.box) : corridorFilter(part.line, part.radius);
          elements = await fetchPart(filter, { signal, fetchImpl, backoff, busyWaits, timeoutMs, onWait });
        }
        since = Date.now();
        for (const el of elements) seen.set(`${el.type}/${el.id}`, el);
        done++;
        status();
      } catch (e) {
        const canSplit = part.depth < maxDepth && (part.box || part.line?.length > 2 || (part.tile && part.tile[0] < 17));
        if (!(e instanceof TooBig) || !canSplit) { failure = e; throw e; }
        const kids = part.tile
          ? [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => ({ tile: [part.tile[0] + 1, part.tile[1] * 2 + dx, part.tile[2] * 2 + dy], depth: part.depth + 1 }))
          : part.box
          ? splitBox(part.box).map((box) => ({ box, depth: part.depth + 1 }))
          : [part.line.slice(0, Math.ceil(part.line.length / 2) + 1), part.line.slice(Math.ceil(part.line.length / 2))]
            .map((line) => ({ line, radius: part.radius, depth: part.depth + 1 }));
        queue.push(...kids);
        total += kids.length - 1;
        status();
      }
    }
  };
  // keep two workers busy, and keep going while splits add more work
  try {
    // two at a time: the public servers allow two requests per user
    while (queue.length && !failure) await Promise.all([worker(), worker()]);
  } finally {
    clearInterval(ticker);
  }
  return { elements: [...seen.values()] };
}

const ROAD_SPEC = {
  motorway: { w: 11, lanes: 3, prio: 10 },
  trunk: { w: 9.5, lanes: 2, prio: 9 },
  primary: { w: 8, lanes: 2, prio: 8 },
  secondary: { w: 7.5, lanes: 2, prio: 7 },
  tertiary: { w: 7, lanes: 2, prio: 6 },
  motorway_link: { w: 5.5, lanes: 1, prio: 5 },
  trunk_link: { w: 5.5, lanes: 1, prio: 5 },
  primary_link: { w: 5.5, lanes: 1, prio: 5 },
  secondary_link: { w: 5.5, lanes: 1, prio: 5 },
  tertiary_link: { w: 5.5, lanes: 1, prio: 5 },
  unclassified: { w: 5.5, lanes: 2, prio: 4 },
  residential: { w: 6, lanes: 2, prio: 4 },
  living_street: { w: 5, lanes: 1, prio: 3 },
  road: { w: 5.5, lanes: 2, prio: 3 },
  raceway: { w: 12, lanes: 1, prio: 11 },
  service: { w: 4, lanes: 1, prio: 2 },
  track: { w: 3.2, lanes: 1, prio: 1, dirt: true },
  path: { w: 1.8, lanes: 1, prio: 0, dirt: true, trail: true },
  bridleway: { w: 2.2, lanes: 1, prio: 0, dirt: true, trail: true },
  cycleway: { w: 2.2, lanes: 1, prio: 0, trail: true },
  // sidewalks and plazas (the "Street details" option)
  footway: { w: 1.8, lanes: 1, prio: 0, sidewalk: true },
  pedestrian: { w: 4, lanes: 1, prio: 0, sidewalk: true },
};
const UNPAVED = /^(unpaved|gravel|fine_gravel|dirt|earth|ground|grass|sand|mud|compacted|pebblestone|woodchips)$/;

export function roadSpec(tags) {
  const spec = ROAD_SPEC[tags.highway];
  if (!spec) return null;
  if (tags.area === 'yes') return null;
  let lanes = parseInt(tags.lanes, 10);
  let width = parseFloat(tags.width);
  const oneway = tags.oneway === 'yes' || tags.highway === 'motorway' || tags.junction === 'roundabout';
  if (!(width > 2 && width < 40)) {
    width = lanes > 0 ? lanes * (spec.w >= 7 ? 3.6 : 3.1) + 1 : spec.w;
  }
  if (!(lanes > 0)) lanes = spec.lanes;
  const dirt = spec.dirt ? !/^(asphalt|paved|concrete)/.test(tags.surface || '') : UNPAVED.test(tags.surface || '');
  if (spec.trail && !(spec.dirt || UNPAVED.test(tags.surface || '')) && tags.highway === 'cycleway') return null;
  if (spec.sidewalk && (tags.footway === 'crossing' || tags.indoor === 'yes' || UNPAVED.test(tags.surface || ''))) return null;
  return {
    trail: !!spec.trail,
    sidewalk: !!spec.sidewalk,
    kind: tags.highway,
    width,
    lanes,
    oneway,
    prio: spec.prio,
    surface: dirt ? 'dirt' : 'asphalt',
    bridge: tags.bridge && tags.bridge !== 'no',
    tunnel: tags.tunnel && tags.tunnel !== 'no',
    layer: parseInt(tags.layer, 10) || 0,
    name: tags.name || tags.ref || '',
  };
}

function areaType(t) {
  if (t.natural === 'water' || t.landuse === 'reservoir' || t.landuse === 'basin' || t.waterway === 'riverbank') return 'water';
  if (t.natural === 'wood' || t.landuse === 'forest' || t.landuse === 'orchard') return 'forest';
  if (t.natural === 'scrub' || t.natural === 'heath') return 'scrub';
  if (t.natural === 'sand' || t.natural === 'beach') return 'sand';
  if (t.natural === 'bare_rock' || t.natural === 'scree' || t.landuse === 'quarry') return 'rock';
  if (t.natural === 'wetland') return 'mud';
  if (t.landuse === 'farmland' || t.landuse === 'vineyard') return 'farmland';
  if (t.amenity === 'parking') return 'parking';
  if (['commercial', 'industrial', 'retail'].includes(t.landuse)) return 'concrete';
  if (t.landuse || t.leisure || t.natural) return 'grass';
  return null;
}

function joinRings(segs) {
  const rings = [];
  const pool = segs.filter((s) => s.length > 1).map((s) => s.slice());
  const same = (a, b) => Math.abs(a[0] - b[0]) < 1e-3 && Math.abs(a[1] - b[1]) < 1e-3;
  while (pool.length) {
    let ring = pool.shift();
    let grew = true;
    while (!same(ring[0], ring[ring.length - 1]) && grew) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i];
        const end = ring[ring.length - 1];
        if (same(end, s[0])) ring = ring.concat(s.slice(1));
        else if (same(end, s[s.length - 1])) ring = ring.concat(s.slice(0, -1).reverse());
        else continue;
        pool.splice(i, 1);
        grew = true;
        break;
      }
    }
    if (ring.length >= 4) rings.push(ring);
  }
  return rings;
}

const CONIFERS = /^(pinus|picea|abies|cedrus|pseudotsuga|sequoia|sequoiadendron|cupressus|juniperus|thuja|larix|tsuga|taxus|araucaria|calocedrus|chamaecyparis)$/i;
export function leafOf(t) {
  if (t.leaf_type === 'needleleaved' || CONIFERS.test(t.genus || '')) return 'needle';
  if (t.leaf_type === 'broadleaved' || t.genus || t.species) return 'broad';
  if (t.leaf_type === 'mixed') return 'mixed';
  return '';
}

export function buildingHeight(t) {
  const h = parseFloat(t.height || t['building:height']);
  if (h > 1 && h < 600) return h;
  const lv = parseFloat(t['building:levels']);
  if (lv > 0 && lv < 200) return lv * 3.2 + 1;
  const small = /^(garage|garages|shed|hut|cabin|carport|kiosk|roof)$/.test(t.building);
  if (small) return 3;
  if (/^(house|detached|semidetached_house|bungalow)$/.test(t.building)) return 6.5;
  if (/^(industrial|warehouse|retail|commercial|supermarket)$/.test(t.building)) return 9;
  if (/^(apartments|office)$/.test(t.building)) return 15;
  return 7;
}

export function parseOSM(json, proj) {
  const roads = [], buildings = [], areas = [], waterways = [], rails = [], barriers = [], trees = [], lamps = [], power = [], signals = [], stops = [], crossings = [];
  const P = (g) => g.map((p) => proj.toLocal(p.lat, p.lon));
  for (const el of json.elements || []) {
    const t = el.tags || {};
    if (el.type === 'node') {
      if (t.natural === 'tree') {
        const [x, y] = proj.toLocal(el.lat, el.lon);
        trees.push({ x, y, leaf: leafOf(t), height: parseFloat(t.height) || 0, crown: parseFloat(t.diameter_crown) || 0 });
      }
      else if (t.highway === 'street_lamp') lamps.push(proj.toLocal(el.lat, el.lon));
      else if (t.highway === 'traffic_signals') signals.push(proj.toLocal(el.lat, el.lon));
      else if (t.highway === 'stop') stops.push(proj.toLocal(el.lat, el.lon));
      else if (t.highway === 'crossing') crossings.push(proj.toLocal(el.lat, el.lon));
      continue;
    }
    if (el.type === 'way' && el.geometry) {
      const pts = P(el.geometry);
      const closed = el.nodes && el.nodes[0] === el.nodes[el.nodes.length - 1] && pts.length >= 4;
      if (t.highway) {
        const spec = roadSpec(t);
        if (spec && !spec.tunnel) roads.push({ id: el.id, nodes: el.nodes, pts, ...spec });
        continue;
      }
      if (t.building && closed) {
        buildings.push({ id: el.id, ring: pts, height: buildingHeight(t), kind: t.building, roof: t['roof:shape'], colour: t['building:colour'], roofColour: t['roof:colour'], levels: parseFloat(t['building:levels']) || 0 });
        continue;
      }
      if (t.railway === 'rail') { if (!t.tunnel) rails.push({ pts, bridge: t.bridge === 'yes' }); continue; }
      if (t.barrier) { barriers.push({ pts, kind: t.barrier }); continue; }
      if (t.power) { if (t.location !== 'underground') power.push({ pts, kind: t.power }); continue; }
      if (t.waterway && !closed) {
        const w = parseFloat(t.width) || (t.waterway === 'river' ? 14 : t.waterway === 'canal' ? 10 : 3);
        waterways.push({ pts, width: w });
        continue;
      }
      const at = areaType(t);
      if (at && closed) areas.push({ type: at, rings: [pts], leaf: leafOf(t) });
    } else if (el.type === 'relation' && el.members) {
      const outers = el.members.filter((m) => m.type === 'way' && m.role !== 'inner' && m.geometry).map((m) => P(m.geometry));
      const inners = el.members.filter((m) => m.type === 'way' && m.role === 'inner' && m.geometry).map((m) => P(m.geometry));
      const outerRings = joinRings(outers);
      if (t.building) {
        for (const r of outerRings) buildings.push({ id: el.id, ring: r, height: buildingHeight(t), kind: t.building });
        continue;
      }
      const at = areaType(t);
      if (at && outerRings.length) areas.push({ type: at, rings: [...outerRings, ...joinRings(inners)], leaf: leafOf(t) });
    }
  }
  return { roads, buildings, areas, waterways, rails, barriers, trees, lamps, power, signals, stops, crossings };
}
