const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

export const bboxFilter = (b) => `(${b.s},${b.w},${b.n},${b.e})`;
export const corridorFilter = (latlngs, radius) =>
  `(around:${Math.round(radius)},${latlngs.map(([a, o]) => `${a.toFixed(6)},${o.toFixed(6)}`).join(',')})`;

export async function fetchOSM(filter, { signal, onStatus = () => {}, timeoutMs = 75000 } = {}) {
  const b = filter;
  const q = `[out:json][timeout:150];
(
  way["highway"]${b};
  way["building"]${b};
  relation["building"]${b};
  way["natural"~"^(wood|water|scrub|sand|beach|bare_rock|scree|grassland|heath|wetland)$"]${b};
  relation["natural"~"^(wood|water)$"]${b};
  way["landuse"~"^(forest|grass|meadow|farmland|orchard|vineyard|residential|commercial|industrial|retail|quarry|recreation_ground|cemetery|village_green|reservoir|basin)$"]${b};
  relation["landuse"~"^(forest|reservoir|farmland|meadow|grass)$"]${b};
  way["leisure"~"^(park|pitch|golf_course|garden)$"]${b};
  way["waterway"~"^(riverbank|river|stream|canal)$"]${b};
  way["amenity"="parking"]${b};
  way["railway"="rail"]${b};
  way["barrier"~"^(wall|guard_rail|retaining_wall)$"]${b};
  way["power"~"^(line|minor_line)$"]${b};
  node["natural"="tree"]${b};
  node["highway"="street_lamp"]${b};
);
out geom qt;`;
  let lastErr;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let round = 0; round < 2; round++) {
    for (const url of ENDPOINTS) {
      const host = new URL(url).host;
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(new Error(`Overpass timed out at ${host}`)), timeoutMs);
      const onAbort = () => ctl.abort(signal.reason);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        onStatus(round ? `retrying ${host}` : `asking ${host}`);
        const res = await fetch(url, {
          method: 'POST',
          body: 'data=' + encodeURIComponent(q),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: ctl.signal,
        });
        if (res.status === 429 || res.status === 504) { onStatus(`${host} is busy`); await sleep(4000); throw new Error(`Overpass ${res.status} at ${host}`); }
        if (!res.ok) throw new Error(`Overpass ${res.status} at ${host}`);
        onStatus(`receiving from ${host}`);
        const json = await res.json();
        if (json.remark && /runtime error|timed out/i.test(json.remark) && !json.elements?.length) throw new Error(`Overpass: ${json.remark}`);
        return json;
      } catch (e) {
        if (signal?.aborted) throw e;
        lastErr = ctl.signal.aborted && ctl.signal.reason instanceof Error ? ctl.signal.reason : e;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }
  }
  throw lastErr || new Error('All Overpass servers failed');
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
  return {
    trail: !!spec.trail,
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
function leafOf(t) {
  if (t.leaf_type === 'needleleaved' || CONIFERS.test(t.genus || '')) return 'needle';
  if (t.leaf_type === 'broadleaved' || t.genus || t.species) return 'broad';
  if (t.leaf_type === 'mixed') return 'mixed';
  return '';
}

function buildingHeight(t) {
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
  const roads = [], buildings = [], areas = [], waterways = [], rails = [], barriers = [], trees = [], lamps = [], power = [];
  const P = (g) => g.map((p) => proj.toLocal(p.lat, p.lon));
  for (const el of json.elements || []) {
    const t = el.tags || {};
    if (el.type === 'node') {
      if (t.natural === 'tree') {
        const [x, y] = proj.toLocal(el.lat, el.lon);
        trees.push({ x, y, leaf: leafOf(t), height: parseFloat(t.height) || 0, crown: parseFloat(t.diameter_crown) || 0 });
      }
      else if (t.highway === 'street_lamp') lamps.push(proj.toLocal(el.lat, el.lon));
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
  return { roads, buildings, areas, waterways, rails, barriers, trees, lamps, power };
}
