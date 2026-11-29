// Map data from Overture Maps (https://overturemaps.org): OpenStreetMap plus extra building
// footprints, published as PMTiles on Amazon S3. Fast and not rate limited.
//
// Tiles cut features at their edges, so every feature is clipped to its own tile and the
// pieces are put back together by Overture's stable feature ids.
import { PMTiles } from 'pmtiles';
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { tileXToLon, tileYToLat } from './geo.js';
import { roadSpec, leafOf, buildingHeight } from './osm.js';

const CATALOG = 'https://stac.overturemaps.org/catalog.json';
const KNOWN_RELEASE = '2026-11-18.0';
const tilesUrl = (release, theme) => `https://overturemaps-extras-us-west-2.s3.amazonaws.com/tiles/${release}/${theme}.pmtiles`;

let releaseP = null;
export function latestRelease(fetchImpl = fetch) {
  releaseP ??= fetchImpl(CATALOG)
    .then((r) => (r.ok ? r.json() : null))
    .then((c) => c?.latest || KNOWN_RELEASE)
    .catch(() => KNOWN_RELEASE);
  return releaseP;
}

const parse = (v) => {
  if (typeof v !== 'string' || !/^[[{]/.test(v)) return v;
  try { return JSON.parse(v); } catch { return v; }
};

// ---- geometry helpers (tile coordinates, 0..extent) ---------------------------------

function clipRing(ring, E) {
  let pts = ring;
  const edges = [
    (p) => p[0] >= 0, (p) => p[0] <= E, (p) => p[1] >= 0, (p) => p[1] <= E,
  ];
  const cut = [
    (a, b) => [0, a[1] + ((b[1] - a[1]) * (0 - a[0])) / (b[0] - a[0])],
    (a, b) => [E, a[1] + ((b[1] - a[1]) * (E - a[0])) / (b[0] - a[0])],
    (a, b) => [a[0] + ((b[0] - a[0]) * (0 - a[1])) / (b[1] - a[1]), 0],
    (a, b) => [a[0] + ((b[0] - a[0]) * (E - a[1])) / (b[1] - a[1]), E],
  ];
  for (let e = 0; e < 4 && pts.length; e++) {
    const out = [];
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], b = pts[(k + 1) % pts.length];
      const ia = edges[e](a), ib = edges[e](b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut[e](a, b));
    }
    pts = out;
  }
  return pts;
}

function clipLine(line, E) {
  const pieces = [];
  let cur = [];
  for (let k = 0; k + 1 < line.length; k++) {
    let [x0, y0] = line[k], [x1, y1] = line[k + 1];
    // Liang-Barsky
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    let ok = true;
    for (const [p, q] of [[-dx, x0], [dx, E - x0], [-dy, y0], [dy, E - y0]]) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; } else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
    }
    if (!ok) { if (cur.length > 1) pieces.push(cur); cur = []; continue; }
    const a = [x0 + dx * t0, y0 + dy * t0], b = [x0 + dx * t1, y0 + dy * t1];
    if (!cur.length) cur.push(a);
    cur.push(b);
    if (t1 < 1) { if (cur.length > 1) pieces.push(cur); cur = []; }
  }
  if (cur.length > 1) pieces.push(cur);
  return pieces;
}

// MVT polygons: rings with the same winding as the first ring start a new polygon.
function classifyRings(rings) {
  const area = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[i][1] + r[j][1]); return s; };
  const polys = [];
  let sign = 0, cur = null;
  for (const r of rings) {
    const a = area(r);
    if (a === 0) continue;
    if (!sign) sign = Math.sign(a);
    if (Math.sign(a) === sign) { cur = [r]; polys.push(cur); } else cur?.push(r);
  }
  return polys;
}

// ---- tile reading -----------------------------------------------------------------------

function readTile(data) {
  return new VectorTile(new PbfReader(new Uint8Array(data)));
}

/** Download the Overture tiles covering z14 tiles `tiles` ([x, y]). */
export async function fetchOverture(tiles, proj, { signal, onProgress = () => {}, fetchImpl = fetch } = {}) {
  const release = await latestRelease(fetchImpl);
  const themes = {
    buildings: { z: 14, src: new PMTiles(tilesUrl(release, 'buildings')) },
    transportation: { z: 14, src: new PMTiles(tilesUrl(release, 'transportation')) },
    base: { z: 13, src: new PMTiles(tilesUrl(release, 'base')) },
  };
  const jobs = [];
  for (const [name, t] of Object.entries(themes)) {
    const seen = new Set();
    for (const [x, y] of tiles) {
      const s = 2 ** (14 - t.z), tx = Math.floor(x / s), ty = Math.floor(y / s);
      const key = `${tx}/${ty}`;
      if (seen.has(key)) continue;
      seen.add(key);
      jobs.push({ theme: name, z: t.z, x: tx, y: ty, src: t.src });
    }
  }
  const out = newCollector(proj);
  let done = 0;
  const queue = jobs.slice();
  const worker = async () => {
    while (queue.length) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const job = queue.shift();
      let res;
      for (let attempt = 0; ; attempt++) {
        try {
          res = await job.src.getZxy(job.z, job.x, job.y, signal);
          break;
        } catch (e) {
          if (signal?.aborted || attempt >= 3) throw e;
          await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
        }
      }
      if (res?.data) collect(out, job, readTile(res.data));
      onProgress(++done / jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, jobs.length) }, worker));
  return finish(out, release);
}

function newCollector(proj) {
  return {
    proj,
    roads: new Map(), // id -> { props, pieces: [[local pts]] }
    rails: [], buildings: [], areas: [], waterways: [], barriers: [], trees: [], lamps: [], power: [],
    signals: [], stops: [], crossings: [],
    connectorUse: new Map(),
  };
}

function collect(out, job, vt) {
  const { z, x, y } = job;
  const toLocal = (E) => ([px, py]) => {
    const lon = tileXToLon(x + px / E, z), lat = tileYToLat(y + py / E, z);
    return out.proj.toLocal(lat, lon);
  };
  for (const [layerName, layer] of Object.entries(vt.layers)) {
    const E = layer.extent;
    const L = toLocal(E);
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i);
      const p = f.properties;
      const geom = f.loadGeometry().map((r) => r.map((pt) => [pt.x, pt.y]));
      if (f.type === 1) {
        for (const r of geom) for (const pt of r) {
          if (pt[0] < 0 || pt[1] < 0 || pt[0] >= E || pt[1] >= E) continue;
          point(out, layerName, p, L(pt));
        }
      } else if (f.type === 2) {
        const pieces = geom.flatMap((line) => clipLine(line, E)).map((l) => l.map(L));
        if (pieces.length) line(out, layerName, p, pieces);
      } else if (f.type === 3) {
        for (const poly of classifyRings(geom)) {
          const rings = poly.map((r) => clipRing(r, E)).filter((r) => r.length >= 3).map((r) => {
            const lr = r.map(L);
            lr.push(lr[0]);
            return lr;
          });
          if (rings.length) polygon(out, layerName, p, rings);
        }
      }
    }
  }
}

const sourceTags = (p) => (typeof p.source_tags === 'string' ? parse(p.source_tags) : p.source_tags) || {};

function point(out, layer, p, [x, y]) {
  if (layer === 'land' && p.class === 'tree') {
    const t = sourceTags(p);
    out.trees.push({ x, y, leaf: leafOf(t), height: parseFloat(t.height) || 0, crown: parseFloat(t.diameter_crown) || 0 });
  } else if (layer === 'infrastructure') {
    if (p.class === 'street_lamp') out.lamps.push([x, y]);
    else if (p.class === 'traffic_signals') out.signals.push([x, y]);
    else if (p.class === 'stop') out.stops.push([x, y]);
    else if (p.class === 'crossing') out.crossings.push([x, y]);
  }
}

const ROAD_CLASS = {
  motorway: 'motorway', trunk: 'trunk', primary: 'primary', secondary: 'secondary', tertiary: 'tertiary',
  residential: 'residential', living_street: 'living_street', unclassified: 'unclassified', service: 'service',
  track: 'track', path: 'path', bridleway: 'bridleway', cycleway: 'cycleway', unknown: 'road',
  footway: 'footway', pedestrian: 'pedestrian',
};

function line(out, layer, p, pieces) {
  if (layer === 'segment' && p.subtype === 'road') {
    const id = p.id;
    let r = out.roads.get(id);
    if (!r) { r = { props: p, pieces: [] }; out.roads.set(id, r); }
    r.pieces.push(...pieces);
  } else if (layer === 'segment' && p.subtype === 'rail') {
    const flags = JSON.stringify(parse(p.rail_flags) || '');
    if (/is_tunnel|is_underground/.test(flags)) return;
    for (const pts of pieces) out.rails.push({ pts, bridge: /is_bridge/.test(flags) });
  } else if (layer === 'water') {
    const w = { river: 14, canal: 10, stream: 3, drain: 2, ditch: 1.5 }[p.class];
    if (w) for (const pts of pieces) out.waterways.push({ pts, width: w });
  } else if (layer === 'infrastructure') {
    if (p.class === 'power_line' || p.class === 'minor_line') for (const pts of pieces) out.power.push({ pts, kind: p.class === 'power_line' ? 'line' : 'minor_line' });
    else if (['guard_rail', 'fence', 'wall', 'hedge'].includes(p.class)) for (const pts of pieces) out.barriers.push({ pts, kind: p.class });
  } else if (layer === 'land' && p.class === 'tree_row') {
    for (const pts of pieces) {
      for (let k = 1; k < pts.length; k++) {
        const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
        const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 8));
        for (let s = 0; s < n; s++) out.trees.push({ x: ax + ((bx - ax) * s) / n, y: ay + ((by - ay) * s) / n, leaf: '', height: 0, crown: 0 });
      }
    }
  }
}

const LAND = { wood: 'forest', forest: 'forest', scrub: 'scrub', heath: 'scrub', grass: 'grass', grassland: 'grass', meadow: 'grass', sand: 'sand', beach: 'sand', dune: 'sand', bare_rock: 'rock', rock: 'rock', scree: 'rock', shingle: 'rock', wetland: 'mud', marsh: 'mud', swamp: 'mud', bog: 'mud', desert: 'sand' };
const LAND_USE = {
  commercial: 'concrete', industrial: 'concrete', retail: 'concrete', parking: 'parking', farmland: 'farmland', orchard: 'farmland',
  vineyard: 'farmland', farmyard: 'farmland', grass: 'grass', park: 'grass', pitch: 'grass', recreation_ground: 'grass', village_green: 'grass',
  cemetery: 'grass', golf_course: 'grass', garden: 'grass', meadow: 'grass', forest: 'forest', quarry: 'rock', landfill: 'mud',
};
const LAND_COVER = { forest: 'forest', shrub: 'scrub', grass: 'grass', crop: 'farmland', barren: 'sand', wetland: 'mud', mangrove: 'forest' };

function polygon(out, layer, p, rings) {
  if (layer === 'building') {
    if (p.is_underground === true || p.is_underground === 'true') return;
    const tags = {
      building: p.class || p.subtype || 'yes',
      height: p.height, 'building:levels': p.num_floors,
      'roof:shape': p.roof_shape,
    };
    out.buildings.push({
      id: p.id, ring: rings[0], height: buildingHeight(tags), kind: tags.building,
      roof: p.roof_shape, colour: p.facade_color, roofColour: p.roof_color, levels: +p.num_floors || 0,
    });
  } else if (layer === 'land') {
    const type = LAND[p.class] || LAND[p.subtype];
    if (type) out.areas.push({ type, rings, leaf: leafOf(sourceTags(p)), prio: 2 });
  } else if (layer === 'land_use') {
    const type = LAND_USE[p.class] || (p.subtype === 'agriculture' ? 'farmland' : null);
    if (type) out.areas.push({ type, rings, leaf: '', prio: 1 });
  } else if (layer === 'land_cover') {
    const type = LAND_COVER[p.subtype];
    if (type) out.areas.push({ type, rings, leaf: '', prio: 0 });
  } else if (layer === 'water') {
    if (p.class === 'swimming_pool' || p.class === 'fountain') return;
    out.areas.push({ type: 'water', rings, leaf: '', prio: 3 });
  }
}

// Chain the clipped pieces of one road back into continuous lines.
function chain(pieces) {
  const same = (a, b) => Math.abs(a[0] - b[0]) < 0.6 && Math.abs(a[1] - b[1]) < 0.6;
  const pool = pieces.map((p) => p.slice());
  const out = [];
  while (pool.length) {
    let cur = pool.shift();
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < pool.length; i++) {
        const q = pool[i];
        if (same(cur[cur.length - 1], q[0])) cur = cur.concat(q.slice(1));
        else if (same(q[q.length - 1], cur[0])) cur = q.concat(cur.slice(1));
        else continue;
        pool.splice(i, 1);
        grew = true;
        break;
      }
    }
    out.push(cur);
  }
  return out;
}

// Overture flags can cover only part of a segment ("between": [from, to] as fractions of its
// length). Split a line at those fractions; returns [{ pts, flags: Set }].
function splitByRanges(pts, rules) {
  const acc = [0];
  for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const total = acc[acc.length - 1] || 1;
  const cuts = new Set([0, 1]);
  for (const r of rules) if (Array.isArray(r.between)) { cuts.add(Math.max(0, Math.min(1, r.between[0]))); cuts.add(Math.max(0, Math.min(1, r.between[1]))); }
  const sorted = [...cuts].sort((a, b) => a - b);
  const at = (f) => {
    const d = f * total;
    let k = 1;
    while (k < acc.length - 1 && acc[k] < d) k++;
    const t = (d - acc[k - 1]) / (acc[k] - acc[k - 1] || 1);
    return [pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t, pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t];
  };
  const out = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const f0 = sorted[i], f1 = sorted[i + 1];
    if (f1 - f0 < 1e-6) continue;
    const piece = [at(f0)];
    for (let k = 1; k < pts.length - 1; k++) if (acc[k] / total > f0 && acc[k] / total < f1) piece.push(pts[k]);
    piece.push(at(f1));
    const mid = (f0 + f1) / 2;
    const flags = new Set();
    for (const r of rules) {
      const [a, b] = Array.isArray(r.between) ? r.between : [0, 1];
      if (mid >= a && mid <= b) for (const v of r.values || []) flags.add(v);
    }
    out.push({ pts: piece, flags });
  }
  return out;
}

function finish(out, release) {
  const roads = [];
  for (const [id, { props: p, pieces }] of out.roads) {
    const cls = ROAD_CLASS[p.class];
    if (!cls) continue;
    const rules = Array.isArray(parse(p.road_flags)) ? parse(p.road_flags) : [];
    const flags = JSON.stringify(rules.filter((r) => !r.between));
    const access = parse(p.access_restrictions);
    const oneway = Array.isArray(access) && access.some((a) => a.access_type === 'denied' && a.when?.heading === 'backward' && Object.keys(a.when).length === 1);
    const surf = parse(p.road_surface);
    const surface = Array.isArray(surf) ? surf[0]?.value : undefined;
    const level = parse(p.level_rules);
    if (p.subclass === 'crosswalk' || p.subclass === 'steps') continue;
    const tags = {
      highway: /is_link/.test(flags) && ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'].includes(cls) ? `${cls}_link` : cls,
      surface: surface === 'paved' ? 'asphalt' : surface,
      bridge: /is_bridge/.test(flags) ? 'yes' : undefined,
      tunnel: /is_tunnel/.test(flags) ? 'yes' : undefined,
      oneway: oneway ? 'yes' : undefined,
      layer: Array.isArray(level) ? String(level[0]?.value ?? '') : undefined,
      name: p['@name'],
    };
    const spec = roadSpec(tags);
    if (!spec || spec.tunnel) continue;
    const conns = parse(p.connectors);
    const first = Array.isArray(conns) ? conns.find((c) => c.at === 0)?.connector_id : null;
    const last = Array.isArray(conns) ? conns.find((c) => c.at === 1)?.connector_id : null;
    // connector ids let the world builder spot junctions, like OSM node ids do
    const nodes = [first || `${id}:a`, last || `${id}:b`];
    const chains = chain(pieces).filter((c) => c.length >= 2);
    const partial = rules.some((r) => r.between && r.values?.some((v) => v === 'is_bridge' || v === 'is_tunnel'));
    for (const pts of chains) {
      // fractions only line up when the whole segment is here in one piece
      if (!partial || chains.length > 1) { roads.push({ id, pts, ...spec, nodes }); continue; }
      const parts = splitByRanges(pts, rules);
      parts.forEach((part, i) => {
        if (part.flags.has('is_tunnel')) return;
        roads.push({
          id, pts: part.pts, ...spec, bridge: spec.bridge || part.flags.has('is_bridge'),
          nodes: [i === 0 ? nodes[0] : `${id}:${i}`, i === parts.length - 1 ? nodes[1] : `${id}:${i + 1}`],
        });
      });
    }
  }
  return {
    source: `Overture Maps ${release}`,
    roads, buildings: out.buildings, areas: out.areas, waterways: out.waterways, rails: out.rails,
    barriers: out.barriers, trees: out.trees, lamps: out.lamps, power: out.power.map((p) => ({ pts: p.pts, kind: p.kind })),
    signals: out.signals, stops: out.stops, crossings: out.crossings,
  };
}

export const _test = { clipRing, clipLine, chain, classifyRings, splitByRanges };
