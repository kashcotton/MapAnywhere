import {
  sampleField, nearestIndex, blur, fillPolygon, visitSegment,
  polygonArea, densify, clipPolyline, rng, inside,
} from './raster.js';

export const LAYERS = [
  { key: 'Grass', color: [92, 124, 60], ac: 'GRASS', beam: 'GRASS' },
  { key: 'Asphalt', color: [58, 58, 60], ac: 'ROAD', beam: 'ASPHALT' },
  { key: 'Dirt', color: [124, 100, 72], ac: 'DIRT', beam: 'DIRT' },
  { key: 'ForestFloor', color: [66, 80, 44], ac: 'GRASS', beam: 'GRASS' },
  { key: 'Sand', color: [200, 182, 140], ac: 'SAND', beam: 'SAND' },
  { key: 'Rock', color: [122, 118, 110], ac: 'ROCK', beam: 'ROCK' },
  { key: 'Mud', color: [82, 72, 56], ac: 'DIRT', beam: 'MUD' },
  { key: 'Farmland', color: [138, 128, 78], ac: 'GRASS', beam: 'DIRT' },
  { key: 'Concrete', color: [150, 148, 142], ac: 'ROAD', beam: 'ASPHALT' },
  { key: 'Gravel', color: [140, 132, 118], ac: 'DIRT', beam: 'GRAVEL' },
];
export const L = Object.fromEntries(LAYERS.map((l, i) => [l.key, i]));

const AREA_LAYER = {
  grass: L.Grass, forest: L.ForestFloor, scrub: L.Grass, sand: L.Sand, rock: L.Rock,
  mud: L.Mud, water: L.Mud, farmland: L.Farmland, concrete: L.Concrete, parking: L.Asphalt,
};
const AREA_ORDER = ['farmland', 'grass', 'concrete', 'scrub', 'forest', 'sand', 'rock', 'mud', 'parking', 'water'];
const TREE_DENSITY = { forest: 255, scrub: 64, grass: 4 };

const WALLS_HOUSE = ['wall_plaster', 'wall_siding', 'wall_brick', 'wall_plaster_warm'];
const WALLS_BIG = ['wall_office', 'wall_concrete', 'wall_brick'];
// most roofs are grey or brown shingle, fewer are red tile
const ROOFS_PITCHED = ['roof_shingle', 'roof_shingle', 'roof_slate', 'roof_shingle', 'roof_slate', 'roof_tiles', 'roof_slate', 'roof_shingle', 'roof_tiles', 'roof_slate'];

function colourRGB(c) {
  if (!c) return null;
  const named = { red: [180, 60, 50], darkred: [130, 40, 35], brown: [120, 80, 50], maroon: [120, 40, 40], orange: [210, 120, 60], terracotta: [190, 100, 70],
    black: [30, 30, 30], grey: [128, 128, 128], gray: [128, 128, 128], darkgrey: [80, 80, 80], darkgray: [80, 80, 80], lightgrey: [200, 200, 200], lightgray: [200, 200, 200], silver: [190, 190, 190],
    white: [240, 240, 240], beige: [225, 210, 180], tan: [210, 180, 140], cream: [240, 230, 200], yellow: [220, 200, 90], green: [70, 120, 70], blue: [60, 90, 150] };
  if (named[c.toLowerCase()]) return named[c.toLowerCase()];
  const m = c.match(/^#?([0-9a-f]{6}|[0-9a-f]{3})$/i);
  if (!m) return null;
  const hex = m[1].length === 3 ? m[1].replace(/./g, (d) => d + d) : m[1];
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
}
function roofFromColour(c) {
  const rgb = colourRGB(c);
  if (!rgb) return null;
  const [r, g, b] = rgb;
  if (r > g + 40 && r > b + 40) return 'roof_tiles';
  if (r > b + 15 && g > b) return 'roof_shingle';
  return 'roof_slate';
}
function wallFromColour(c, house) {
  const rgb = colourRGB(c);
  if (!rgb) return null;
  const [r, g, b] = rgb;
  if (r > g + 35 && r > b + 35 && r < 200) return 'wall_brick';
  if (r + g + b > 600) return house ? 'wall_plaster' : 'wall_concrete';
  if (r > b + 20) return 'wall_plaster_warm';
  return house ? 'wall_siding' : 'wall_concrete';
}
const SHOPS = /^(commercial|retail|shop|shops|supermarket|kiosk|mixed_use|hotel|office)$/;
const STOREFRONTS = ['storefront_a', 'storefront_b', 'storefront_c'];
const HOUSEY = /^(house|detached|semidetached_house|bungalow|residential|yes|terrace|farm|cabin|hut|garage|garages|shed|barn|farm_auxiliary|static_caravan)$/;

const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const hash = (n) => { let x = (n | 0) ^ 0x9e3779b9; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0; };

export const DEFAULT_OPTS = {
  buildings: true, houses: true, trees: true, maxTrees: 15000, guardrails: true,
  poles: true, lights: true, trails: false, details: true, seed: 1337,
};

export async function buildWorld({ grid, rawHeights, demRes = 5, osm, route = null, corridor = 0, opts = {}, onStep = () => {} }) {
  const o = { ...DEFAULT_OPTS, ...opts };
  const { Nx, Ny, cell } = grid;
  const NN = Nx * Ny;
  const tick = async (msg) => { onStep(msg); await new Promise((r) => setTimeout(r, 0)); };

  let mask = null;
  let routeLine = null;
  if (route) {
    await tick('Tracing the corridor');
    routeLine = densify(route, 2);
    mask = new Uint8Array(NN);
    for (let s = 1; s < routeLine.length; s++) {
      const [ax, ay] = routeLine[s - 1], [bx, by] = routeLine[s];
      visitSegment(grid, ax, ay, bx, by, corridor, (k) => { mask[k] = 1; });
    }
  }
  const keep = mask ? (x, y) => mask[nearestIndex(grid, x, y)] === 1 : null;
  const clip = (pts, margin) => clipPolyline(pts, grid.hx - margin, grid.hy - margin, keep);

  await tick('Smoothing elevation');
  despike(rawHeights, Nx, Ny, cell);
  const h = blur(rawHeights, Nx, Ny, Math.max(1, (demRes / cell) * 0.6), 2);
  let min = Infinity, max = -Infinity;
  for (let k = 0; k < NN; k++) { if (h[k] < min) min = h[k]; if (h[k] > max) max = h[k]; }
  const baseElevation = min - 10;
  for (let k = 0; k < NN; k++) h[k] -= baseElevation;

  // roads sit on a blurred copy of the terrain, so connected roads meet at the same height
  await tick('Computing road surface');
  const roadField = blur(h, Nx, Ny, 9 / cell, 3);
  const fieldAt = (x, y) => sampleField(roadField, grid, x, y);

  const layers = new Uint8Array(NN);
  const treeDensity = new Uint8Array(NN);
  const treeLeaf = new Uint8Array(NN); // 0 unknown, 1 broad, 2 needle, 3 mixed

  await tick('Painting landcover');
  // coarse land cover first, then land use, then detailed mapped areas
  const areas = osm.areas.slice().sort((a, b) => (a.prio || 0) - (b.prio || 0) || AREA_ORDER.indexOf(a.type) - AREA_ORDER.indexOf(b.type));
  for (const a of areas) {
    const layer = AREA_LAYER[a.type];
    const dens = TREE_DENSITY[a.type] || 0;
    const leaf = { broad: 1, needle: 2, mixed: 3 }[a.leaf] || 0;
    fillPolygon(a.rings, grid, (k) => {
      if (layer !== undefined) layers[k] = layer;
      treeDensity[k] = dens;
      treeLeaf[k] = leaf;
    });
  }

  await tick('Carving water');
  const water = [];
  for (const a of osm.areas) {
    if (a.type !== 'water') continue;
    const outer = a.rings[0];
    if (Math.abs(polygonArea(outer)) < 50) continue;
    const hs = outer.filter((p) => inside(grid, p[0], p[1])).map((p) => sampleField(h, grid, p[0], p[1]));
    if (!hs.length) continue;
    hs.sort((x, y) => x - y);
    const level = hs[Math.floor(hs.length * 0.1)];
    fillPolygon(a.rings, grid, (k) => { h[k] = Math.min(h[k], level - 1.8); treeDensity[k] = 0; });
    water.push({ rings: a.rings, z: level - 0.25 });
  }
  const rivers = [];
  for (const w of osm.waterways) {
    for (const piece of clip(w.pts, 1)) {
      const pts = densify(piece, 3).map(([x, y]) => [x, y, fieldAt(x, y) - 1.2]);
      for (let s = 1; s < pts.length; s++) {
        const [ax, ay, az] = pts[s - 1], [bx, by, bz] = pts[s];
        visitSegment(grid, ax, ay, bx, by, w.width / 2 + 3, (k, d, t) => {
          const zs = az + (bz - az) * t;
          const bed = zs - Math.min(2, 0.6 + w.width * 0.08);
          const target = d < w.width / 2 ? bed : bed + (d - w.width / 2) * 0.8;
          if (target < h[k]) h[k] = target;
          if (d < w.width / 2 + 1) { layers[k] = L.Mud; treeDensity[k] = 0; }
        });
      }
      rivers.push({ pts, width: w.width });
    }
  }

  await tick('Laying roads');
  const nodeUse = new Map();
  const osmRoads = osm.roads.filter((r) => (o.trails || !r.trail) && (o.details || !r.sidewalk));
  for (const r of osmRoads) for (const n of r.nodes || []) nodeUse.set(n, (nodeUse.get(n) || 0) + 1);
  const roads = [];
  for (const r of osmRoads) {
    const first = r.pts[0], last = r.pts[r.pts.length - 1];
    for (const piece of clip(r.pts, 3)) {
      const pts2 = densify(piece, 2);
      if (pts2.length < 2) continue;
      let pts;
      if (r.bridge) {
        const za = fieldAt(pts2[0][0], pts2[0][1]);
        const zb = fieldAt(pts2[pts2.length - 1][0], pts2[pts2.length - 1][1]);
        let total = 0;
        const acc = [0];
        for (let s = 1; s < pts2.length; s++) acc.push((total += Math.hypot(pts2[s][0] - pts2[s - 1][0], pts2[s][1] - pts2[s - 1][1])));
        pts = pts2.map(([x, y], s) => [x, y, za + (zb - za) * (acc[s] / (total || 1))]);
      } else {
        // sidewalks sit a kerb's height above the road
        pts = pts2.map(([x, y]) => [x, y, fieldAt(x, y) + (r.sidewalk ? 0.14 : 0)]);
      }
      roads.push({
        ...r,
        pts,
        joinStart: piece[0] === first && nodeUse.get(r.nodes?.[0]) > 1,
        joinEnd: piece[piece.length - 1] === last && nodeUse.get(r.nodes?.[r.nodes.length - 1]) > 1,
      });
    }
  }

  const roadExcess = new Float32Array(NN).fill(1e9);
  const rails = [];
  {
    const roadTarget = new Float32Array(NN);
    const roadShoulder = new Uint8Array(NN);
    const roadSurf = new Uint8Array(NN);
    const flatten = (pts, width, surf, shoulder) => {
      const sh = Math.round(shoulder * 10);
      for (let s = 1; s < pts.length; s++) {
        const [ax, ay, az] = pts[s - 1], [bx, by, bz] = pts[s];
        visitSegment(grid, ax, ay, bx, by, width / 2 + shoulder, (k, d, t) => {
          const e = d - width / 2;
          if (e < roadExcess[k]) {
            roadExcess[k] = e;
            roadTarget[k] = az + (bz - az) * t;
            roadShoulder[k] = sh;
            roadSurf[k] = surf;
          }
        });
      }
    };
    for (const r of roads) {
      if (r.bridge) continue;
      flatten(r.pts, r.width, r.sidewalk ? L.Concrete : r.surface === 'dirt' ? L.Dirt : L.Asphalt, r.trail || r.sidewalk ? 1.5 : Math.min(10, 3 + r.width * 0.35));
    }
    for (const rl of osm.rails) {
      for (const piece of clip(rl.pts, 3)) {
        const pts = densify(piece, 3).map(([x, y]) => [x, y, fieldAt(x, y) + 0.25]);
        if (!rl.bridge) flatten(pts, 3.2, L.Gravel, 4);
        rails.push({ pts, bridge: rl.bridge });
      }
    }
    for (let k = 0; k < NN; k++) {
      const e = roadExcess[k];
      const sh = roadShoulder[k] / 10;
      if (e >= sh) continue;
      const target = roadTarget[k] - 0.06;
      const kk = smoothstep(0.4, sh, e);
      h[k] = target + (h[k] - target) * kk;
      if (e < 0.15) layers[k] = roadSurf[k];
      else if (e < 1.1 && roadSurf[k] === L.Asphalt) layers[k] = L.Gravel;
      if (e < 2.5) treeDensity[k] = 0;
    }
  }

  await tick('Detecting cliffs');
  for (let j = 1; j < Ny - 1; j++) {
    for (let i = 1; i < Nx - 1; i++) {
      const k = j * Nx + i;
      const gx = (h[k + 1] - h[k - 1]) / (2 * cell);
      const gy = (h[k + Nx] - h[k - Nx]) / (2 * cell);
      if (gx * gx + gy * gy > 1.0 && (layers[k] === L.Grass || layers[k] === L.ForestFloor || layers[k] === L.Farmland)) {
        layers[k] = L.Rock;
        treeDensity[k] >>= 2;
      }
    }
  }

  await tick('Raising buildings');
  const buildings = [];
  const bmask = new Uint8Array(NN);
  if (o.buildings) {
    // buildings cut by a tile edge arrive in pieces that share an id: give them one base and top
    const pieceCount = new Map(), groupLo = new Map(), groupHi = new Map();
    for (const b of osm.buildings) {
      if (b.id == null) continue;
      pieceCount.set(b.id, (pieceCount.get(b.id) || 0) + 1);
      for (const [x, y] of b.ring) {
        if (!inside(grid, x, y)) continue;
        const z = sampleField(h, grid, x, y);
        groupLo.set(b.id, Math.min(groupLo.get(b.id) ?? Infinity, z));
        groupHi.set(b.id, Math.max(groupHi.get(b.id) ?? -Infinity, z));
      }
    }
    for (const b of osm.buildings) {
      const area = Math.abs(polygonArea(b.ring));
      if (area < 8 || area > 200000) continue;
      if (!b.ring.every((p) => inside(grid, p[0], p[1], 2))) continue;
      const c = b.ring.reduce((a, p) => [a[0] + p[0], a[1] + p[1]], [0, 0]).map((v) => v / b.ring.length);
      if (keep && !keep(c[0], c[1])) continue;
      let lo = Infinity, hi = -Infinity;
      for (const [x, y] of b.ring) {
        const z = sampleField(h, grid, x, y);
        lo = Math.min(lo, z); hi = Math.max(hi, z);
      }
      const pieces = b.id != null ? pieceCount.get(b.id) : 1;
      if (pieces > 1) { lo = groupLo.get(b.id) ?? lo; hi = groupHi.get(b.id) ?? hi; }
      if (roadExcess[nearestIndex(grid, c[0], c[1])] < -0.5 && area < 400) continue;
      const commercialLand = layers[nearestIndex(grid, c[0], c[1])] === L.Concrete;
      fillPolygon([b.ring], grid, (k) => { bmask[k] = 1; treeDensity[k] = 0; if (layers[k] !== L.Asphalt) layers[k] = L.Concrete; });
      const hs = hash(b.id || Math.round(c[0] * 7 + c[1] * 13));
      const isHouse = o.houses && pieces === 1 && area < 350 && b.height <= 12 && HOUSEY.test(b.kind || 'yes') && b.roof !== 'flat';
      const tall = b.height > 14;
      buildings.push({
        id: b.id,
        ring: b.ring,
        base: lo - 0.4,
        top: hi + b.height,
        kind: b.kind,
        house: isHouse,
        wall: wallFromColour(b.colour, isHouse) || (isHouse ? WALLS_HOUSE[hs % WALLS_HOUSE.length] : tall ? 'wall_office' : WALLS_BIG[hs % WALLS_BIG.length]),
        roof: isHouse ? roofFromColour(b.roofColour) || ROOFS_PITCHED[(hs >>> 4) % ROOFS_PITCHED.length] : 'roof_flat',
        pitch: isHouse ? (28 + ((hs >>> 8) % 12)) * (Math.PI / 180) : 0,
        door: o.houses,
        groundHi: hi,
        shopCandidate: o.houses && !isHouse && area >= 60 && b.height >= 4.5 && (SHOPS.test(b.kind || '') || (b.kind === 'yes' && commercialLand)),
        hs,
      });
    }
  }
  const urban = urbanTest(buildings);
  for (const b of buildings) {
    // ground-floor shops on commercial buildings in built-up streets
    b.storefront = b.shopCandidate && urban(b.ring[0][0], b.ring[0][1]) ? STOREFRONTS[b.hs % STOREFRONTS.length] : null;
  }

  await tick('Planting trees');
  const trees = [];
  if (o.trees) {
    const rand = rng(o.seed);
    const spacing = 6.5;
    const nx = Math.floor(grid.width / spacing), ny = Math.floor(grid.height / spacing);
    let seen = 0;
    // [x, y, z, height, conifer, rotation, crown radius]
    const place = (x, y, conifer, height, crown) => {
      const z = sampleField(h, grid, x, y);
      const t = [x, y, z - 0.2, height, conifer ? 1 : 0, rand() * Math.PI * 2, crown || height * (conifer ? 0.27 : 0.34)];
      seen++;
      if (trees.length < o.maxTrees) trees.push(t);
      else { const r = Math.floor(rand() * seen); if (r < o.maxTrees) trees[r] = t; }
    };
    const coniferChance = (leaf, dens) => (leaf === 2 ? 0.92 : leaf === 1 ? 0.04 : leaf === 3 ? 0.5 : dens >= 200 ? 0.4 : 0.15);
    for (let a = 0; a < nx; a++) {
      for (let b = 0; b < ny; b++) {
        const x = -grid.hx + (a + rand()) * spacing, y = -grid.hy + (b + rand()) * spacing;
        const k = nearestIndex(grid, x, y);
        const d = treeDensity[k];
        if (!d || rand() * 255 > d) continue;
        if (mask && !mask[k]) continue;
        if (roadExcess[k] < 3 || bmask[k] || layers[k] === L.Rock || layers[k] === L.Mud) continue;
        const conifer = rand() < coniferChance(treeLeaf[k], d);
        // forest trees grow tall; park trees are smaller
        const big = d >= 200;
        const height = conifer ? (big ? 11 : 8) + rand() * (big ? 9 : 6) : (big ? 9 : 6) + rand() * (big ? 8 : 5);
        place(x, y, conifer, height);
      }
    }
    // individually mapped trees are mostly street and garden trees
    for (const t of osm.trees) {
      const { x, y } = t;
      if (!inside(grid, x, y, 2) || (keep && !keep(x, y))) continue;
      const k = nearestIndex(grid, x, y);
      if (roadExcess[k] < 1.5 || bmask[k]) continue;
      const conifer = t.leaf === 'needle' || (t.leaf === 'mixed' && rand() < 0.5);
      const height = t.height > 2 && t.height < 70 ? t.height : conifer ? 8 + rand() * 6 : 6 + rand() * 5;
      place(x, y, conifer, height, t.crown > 1 && t.crown < 40 ? t.crown / 2 : 0);
    }
  }

  await tick('Placing guardrails, poles and lights');
  const zAt = (x, y) => sampleField(h, grid, x, y);
  const guardrails = [];
  if (o.guardrails) {
    for (const b of osm.barriers) {
      if (b.kind !== 'guard_rail') continue;
      for (const piece of clip(b.pts, 2)) {
        guardrails.push({ pts: densify(piece, 2).map(([x, y]) => [x, y, zAt(x, y)]) });
      }
    }
    for (const r of roads) {
      if (r.trail || r.sidewalk || r.surface !== 'asphalt' || r.prio < 3) continue;
      const w = r.width / 2;
      for (const side of [1, -1]) {
        let run = [];
        const flush = () => { if (run.length >= 10) guardrails.push({ pts: run, auto: true }); run = []; };
        for (let k = 0; k < r.pts.length; k++) {
          const a = r.pts[Math.max(0, k - 1)], b = r.pts[Math.min(r.pts.length - 1, k + 1)];
          let dx = b[0] - a[0], dy = b[1] - a[1];
          const l = Math.hypot(dx, dy) || 1;
          dx /= l; dy /= l;
          const nx = -dy * side, ny = dx * side;
          const [x, y, z] = r.pts[k];
          let need = r.bridge;
          if (!need) {
            const px = x + nx * (w + 7), py = y + ny * (w + 7);
            need = inside(grid, px, py) && z - zAt(px, py) > 2.4;
          }
          if (need) run.push([x + nx * (w + 0.55), y + ny * (w + 0.55), z + 0.03]);
          else flush();
        }
        flush();
      }
    }
  }

  const lamps = [];
  if (o.lights) {
    const seenLamp = new Set();
    const cellKey = (x, y) => `${Math.round(x / 10)},${Math.round(y / 10)}`;
    const add = (x, y, dx, dy) => {
      const key = cellKey(x, y);
      if (seenLamp.has(key) || lamps.length >= 6000) return;
      seenLamp.add(key);
      lamps.push([x, y, zAt(x, y), dx, dy]);
    };
    for (const [x, y] of osm.lamps) {
      if (!inside(grid, x, y, 2) || (keep && !keep(x, y))) continue;
      add(x, y, 0, 0);
    }
    for (const r of roads) {
      if (r.trail || r.sidewalk || r.surface !== 'asphalt' || r.prio < 4 || r.bridge) continue;
      let acc = 0, n = 0;
      for (let k = 1; k < r.pts.length; k++) {
        acc += Math.hypot(r.pts[k][0] - r.pts[k - 1][0], r.pts[k][1] - r.pts[k - 1][1]);
        if (acc < 34) continue;
        acc = 0;
        const [x, y] = r.pts[k];
        if (!urban(x, y)) continue;
        const a = r.pts[k - 1];
        let dx = x - a[0], dy = y - a[1];
        const l = Math.hypot(dx, dy) || 1;
        dx /= l; dy /= l;
        const side = n++ % 2 ? 1 : -1;
        const off = r.width / 2 + 1.1;
        const px = x - dy * off * side, py = y + dx * off * side;
        const ki = nearestIndex(grid, px, py);
        if (bmask[ki] || roadExcess[ki] < 0.3) continue;
        add(px, py, dy * side, -dx * side);
      }
    }
    for (const lamp of lamps) {
      if (lamp[3] || lamp[4]) continue;
      let best = Infinity;
      for (const r of roads) {
        for (let k = 0; k < r.pts.length; k += 3) {
          const d = (r.pts[k][0] - lamp[0]) ** 2 + (r.pts[k][1] - lamp[1]) ** 2;
          if (d < best) { best = d; const l = Math.sqrt(d) || 1; lamp[3] = (r.pts[k][0] - lamp[0]) / l; lamp[4] = (r.pts[k][1] - lamp[1]) / l; }
        }
      }
    }
  }

  const powerLines = [];
  if (o.poles) {
    for (const p of osm.power) {
      for (const piece of clip(p.pts, 2)) {
        if (piece.length < 2) continue;
        powerLines.push({ kind: p.kind, poles: piece.map(([x, y]) => [x, y, zAt(x, y)]) });
      }
    }
  }

  await tick('Adding street details');
  const details = o.details ? streetDetails({ roads, osm, zAt, inside: (x, y) => inside(grid, x, y, 2) && (!keep || keep(x, y)), urban, clip }) : { signals: [], stops: [], crosswalks: [], fences: [] };

  await tick('Choosing spawn point');
  let routeInfo = null;
  let spawn;
  if (routeLine) {
    const pts = routeLine.map(([x, y]) => [x, y, fieldAt(x, y)]);
    routeInfo = routeData(pts);
    spawn = routeSpawn(routeInfo);
  } else {
    spawn = pickSpawn(roads);
  }

  let maxH = 0;
  for (let k = 0; k < NN; k++) { if (h[k] < 0) h[k] = 0; if (h[k] > maxH) maxH = h[k]; }

  const polyLen = (pts) => { let d = 0; for (let k = 1; k < pts.length; k++) d += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]); return d; };
  return {
    grid, cell, width: grid.width, height: grid.height,
    baseElevation, maxHeight: maxH,
    heights: h, layers, roadExcess, mask,
    roads, rails, rivers, water, buildings, trees, guardrails, lamps, powerLines, ...details,
    route: routeInfo, spawn,
    stats: {
      roadKm: roads.reduce((s, r) => s + polyLen(r.pts), 0) / 1000,
      routeKm: routeInfo ? routeInfo.length / 1000 : 0,
      buildings: buildings.length,
      trees: trees.length,
      guardrailKm: guardrails.reduce((s, g) => s + polyLen(g.pts), 0) / 1000,
      poles: powerLines.reduce((s, p) => s + p.poles.length, 0),
      lamps: lamps.length,
      signals: details.signals.length,
      crosswalks: details.crosswalks.length,
      stopSigns: details.stops.length,
      relief: max - min,
    },
  };
}

// Replace samples that sit far off their neighbourhood (bad tiles, nodata values).
// Nothing real stands 80 m off everything within ~15 m.
export function despike(h, Nx, Ny, cell, limit = 80) {
  let fixed = 0;
  for (let pass = 0; pass < 3; pass++) {
    const local = blur(h, Nx, Ny, Math.max(2, Math.round(15 / cell)), 1);
    let n = 0;
    for (let k = 0; k < h.length; k++) if (Math.abs(h[k] - local[k]) > limit) { h[k] = local[k]; n++; }
    fixed += n;
    if (!n) break;
  }
  return fixed;
}

// Built-up area test: enough buildings within ~90 m.
function urbanTest(buildings) {
  const C = 60;
  const occ = new Map();
  for (const b of buildings) {
    const [x, y] = b.ring[0];
    const key = `${Math.floor(x / C)},${Math.floor(y / C)}`;
    occ.set(key, (occ.get(key) || 0) + 1);
  }
  return (x, y) => {
    let n = 0;
    const cx = Math.floor(x / C), cy = Math.floor(y / C);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) n += occ.get(`${cx + a},${cy + b}`) || 0;
    return n >= 6;
  };
}

// Traffic lights, stop signs, crosswalks, kerbs and fences, placed against the real road
// network so they sit on the right side and face the right way.
function streetDetails({ roads, osm, zAt, inside, urban, clip }) {
  const C = 20;
  const index = new Map();
  const drivable = roads.filter((r) => !r.trail && !r.sidewalk);
  for (const r of drivable) {
    for (let k = 0; k < r.pts.length; k++) {
      const key = `${Math.floor(r.pts[k][0] / C)},${Math.floor(r.pts[k][1] / C)}`;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push([r, k]);
    }
  }
  const near = (x, y, maxD) => {
    const cx = Math.floor(x / C), cy = Math.floor(y / C), found = new Map();
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const [r, k] of index.get(`${cx + a},${cy + b}`) || []) {
        const d = Math.hypot(r.pts[k][0] - x, r.pts[k][1] - y);
        if (d > maxD) continue;
        const prev = found.get(r);
        if (!prev || d < prev.d) found.set(r, { r, k, d });
      }
    }
    return [...found.values()].sort((p, q) => p.d - q.d);
  };
  const dirAt = (r, k) => {
    const a = r.pts[Math.max(0, k - 2)], b = r.pts[Math.min(r.pts.length - 1, k + 2)];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  const lift = (r) => 0.03 + r.prio * 0.004;
  // true when (x, y) is clear of every carriageway (with a margin)
  const clear = (x, y, margin = 0.6, skip = null) => {
    const cx = Math.floor(x / C), cy = Math.floor(y / C);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const [r, k] of index.get(`${cx + a},${cy + b}`) || []) {
        if (k === 0 || r === skip) continue;
        const [ax, ay] = r.pts[k - 1], [bx, by] = r.pts[k];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
        if (Math.hypot(ax + t * dx - x, ay + t * dy - y) < r.width / 2 + margin) return false;
      }
    }
    return true;
  };
  const cluster = (pts, radius) => {
    const out = [];
    for (const [x, y] of pts) if (!out.some((c) => Math.hypot(c[0] - x, c[1] - y) < radius)) out.push([x, y]);
    return out;
  };

  // traffic lights: one pole per approach, on the right, arm reaching over the lanes
  const signals = [];
  for (const [x, y] of cluster(osm.signals || [], 18)) {
    if (!inside(x, y) || signals.length > 3000) continue;
    const roadsHere = [];
    for (const hit of near(x, y, 22)) {
      const d = dirAt(hit.r, hit.k);
      if (roadsHere.some((o) => Math.abs(o.d[0] * d[0] + o.d[1] * d[1]) > 0.7)) continue;
      roadsHere.push({ ...hit, d });
      if (roadsHere.length === 2) break;
    }
    for (const { r, k, d } of roadsHere) {
      const p = r.pts[k];
      const off = r.width / 2 + 1.4;
      for (const s of r.oneway ? [1] : [1, -1]) {
        const travel = [d[0] * s, d[1] * s];
        const right = [travel[1], -travel[0]];
        // stand back from the junction on the near side; step further back or out if that
        // spot is in another road, and leave the pole out if nowhere is clear
        let spot = null;
        for (const back of [8, 12, 16, 5]) {
          for (const extra of [0, 1.5]) {
            const px = p[0] + right[0] * (off + extra) - travel[0] * back, py = p[1] + right[1] * (off + extra) - travel[1] * back;
            if (clear(px, py)) { spot = [px, py, extra]; break; }
          }
          if (spot) break;
        }
        if (!spot) continue;
        const [px, py, extra] = spot;
        signals.push({ x: px, y: py, z: zAt(px, py), ax: -right[0], ay: -right[1], arm: Math.min(r.width / 2 + 0.6 + extra, 8), fx: -travel[0], fy: -travel[1] });
      }
    }
  }

  // stop signs: on the right of the approach, facing the driver who has to stop
  const stops = [];
  for (const [x, y] of cluster(osm.stops || [], 6)) {
    if (!inside(x, y)) continue;
    const hit = near(x, y, 14)[0];
    if (!hit) continue;
    const { r, k } = hit;
    const toEnd = k > r.pts.length / 2 ? 1 : -1; // drivers head for the nearer junction
    const d = dirAt(r, k);
    const travel = [d[0] * toEnd, d[1] * toEnd];
    const right = [travel[1], -travel[0]];
    const off = r.width / 2 + 0.9;
    const px = r.pts[k][0] + right[0] * off, py = r.pts[k][1] + right[1] * off;
    if (!clear(px, py, 0.3)) continue;
    stops.push({ x: px, y: py, z: zAt(px, py), fx: -travel[0], fy: -travel[1] });
  }

  // zebra crossings painted across the road
  const crosswalks = [];
  for (const [x, y] of cluster(osm.crossings || [], 8)) {
    if (!inside(x, y)) continue;
    const hit = near(x, y, 5)[0];
    if (!hit || hit.r.prio < 2 || hit.r.bridge) continue;
    const { r, k } = hit;
    const d = dirAt(r, k);
    crosswalks.push({ x: r.pts[k][0], y: r.pts[k][1], z: r.pts[k][2] + lift(r) + 0.014, dx: d[0], dy: d[1], width: r.width });
  }

  // kerbs along paved streets in built-up areas, broken wherever another road joins or
  // crosses so they never run across a junction
  for (const r of drivable) {
    if (r.surface !== 'asphalt' || r.prio < 3 || r.prio > 8 || r.bridge || r.width < 5) continue;
    const mid = r.pts[r.pts.length >> 1];
    if (!urban(mid[0], mid[1])) continue;
    r.curb = {};
    for (const side of [1, -1]) {
      const runs = [];
      let start = -1;
      for (let k = 0; k <= r.pts.length; k++) {
        let ok = false;
        if (k < r.pts.length) {
          const [nx, ny] = (() => { const d = dirAt(r, k); return [-d[1] * side, d[0] * side]; })();
          const off = r.width / 2 + 0.15;
          ok = clear(r.pts[k][0] + nx * off, r.pts[k][1] + ny * off, 0.4, r);
        }
        if (ok && start < 0) start = k;
        if (!ok && start >= 0) { if (k - start >= 3) runs.push([start, k - 1]); start = -1; }
      }
      r.curb[side] = runs;
    }
  }

  const fences = [];
  for (const b of osm.barriers || []) {
    if (!['fence', 'wall', 'hedge'].includes(b.kind)) continue;
    for (const piece of clip(b.pts, 2)) {
      const pts = densify(piece, 3).map(([px, py]) => [px, py, zAt(px, py)]);
      if (pts.length >= 2) fences.push({ kind: b.kind, pts });
    }
  }
  return { signals, stops, crosswalks, fences };
}

function routeData(pts) {
  const acc = [0];
  for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  const length = acc[acc.length - 1];
  return {
    pts, acc, length,
    startS: Math.min(130, Math.max(length * 0.15, Math.min(115, length * 0.4))),
    finishS: Math.max(length - 25, length * 0.9),
  };
}

export function routeAt(route, s, lane = 0) {
  const { pts, acc } = route;
  s = Math.max(0, Math.min(route.length, s));
  let k = 1;
  let lo = 1, hi = pts.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (acc[m] < s) lo = m + 1; else hi = m; }
  k = lo;
  const a = pts[k - 1], b = pts[k];
  const t = (s - acc[k - 1]) / (acc[k] - acc[k - 1] || 1);
  let dx = b[0] - a[0], dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  dx /= l; dy /= l;
  return {
    pos: [a[0] + (b[0] - a[0]) * t + dy * lane, a[1] + (b[1] - a[1]) * t - dx * lane, a[2] + (b[2] - a[2]) * t],
    dir: [dx, dy],
  };
}

function routeSpawn(route) {
  const grid = [];
  for (let s = route.startS - 8; s >= 2 && grid.length < 12; s -= 9) {
    const p = routeAt(route, s, 1.7);
    grid.push({ pos: [p.pos[0], p.pos[1], p.pos[2] + 0.1], dir: p.dir });
  }
  if (!grid.length) { const p = routeAt(route, 0, 1.7); grid.push({ pos: [p.pos[0], p.pos[1], p.pos[2] + 0.1], dir: p.dir }); }
  return { pos: grid[0].pos, dir: grid[0].dir, grid, road: { width: 7 } };
}

export function pickSpawn(roads, gridLength = 110) {
  let best = null;
  for (const needRoom of [true, false]) {
    for (const r of roads) {
      if (r.bridge || r.trail || r.sidewalk || r.pts.length < 6) continue;
      const prioBonus = r.prio * 35 + (r.surface === 'asphalt' ? 60 : 0);
      let acc = 0;
      for (let k = 1; k < r.pts.length - 3; k++) {
        acc += Math.hypot(r.pts[k][0] - r.pts[k - 1][0], r.pts[k][1] - r.pts[k - 1][1]);
        if (k < 3 || (needRoom && acc < gridLength)) continue;
        const [x, y] = r.pts[k];
        const score = Math.hypot(x, y) - prioBonus;
        if (!best || score < best.score) best = { score, road: r, k };
      }
    }
    if (best) break;
  }
  if (!best) {
    return { pos: [0, 0, 0], dir: [0, 1], grid: [{ pos: [0, 0, 0], dir: [0, 1] }], road: null };
  }
  const { road, k } = best;
  const at = (idx) => road.pts[idx];
  const dirAt = (idx) => {
    const a = at(Math.max(0, idx - 2)), b = at(Math.min(road.pts.length - 1, idx + 2));
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return [dx / l, dy / l];
  };
  const lane = road.oneway ? 0 : Math.min(road.width / 4, 1.8);
  const slot = (idx) => {
    const d = dirAt(idx);
    const p = at(idx);
    return { pos: [p[0] + d[1] * lane, p[1] - d[0] * lane, p[2] + 0.1], dir: d };
  };
  const grid = [slot(k)];
  let idx = k, walked = 0;
  while (grid.length < 12 && idx > 0) {
    walked += Math.hypot(at(idx)[0] - at(idx - 1)[0], at(idx)[1] - at(idx - 1)[1]);
    idx--;
    if (walked >= 9) { grid.push(slot(idx)); walked = 0; }
  }
  return { pos: grid[0].pos, dir: grid[0].dir, grid, road };
}
