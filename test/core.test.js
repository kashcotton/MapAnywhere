import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { buildWorld, LAYERS, routeAt, despike } from '../src/build/world.js';
import { terrainMeshes, sceneMeshes, roadMeshes, buildingMeshes, guardrailMeshes, lampMeshes, powerMeshes } from '../src/build/meshes.js';
import { writeKN5, toKN5Mesh, kn5Dummy } from '../src/export/kn5.js';
import { writeTer, quantizeHeights, squareTerrain } from '../src/export/beamng.js';
import { buildAiLine, writeFastLane } from '../src/export/acai.js';
import { writeDAE } from '../src/export/dae.js';
import { encodePNG, decodePNG } from '../src/export/png.js';
import { makeProjection } from '../src/data/geo.js';
import { sampleField, makeGrid } from '../src/build/raster.js';
import { parseOSM, roadSpec, fetchOSM, tileBox, routePieces } from '../src/data/osm.js';

const size = 512, N = 256;
const grid = makeGrid(size, size, 2);
function rawHeights() {
  const h = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) h[j * N + i] = 300 + 18 * Math.sin(i / 30) + 12 * Math.cos(j / 22) + i * 0.1;
  return h;
}
const proj = makeProjection(45, 7);
const ll = (x, y) => { const [lat, lon] = proj.toLatLon(x, y); return { lat, lon }; };
const osmJson = {
  elements: [
    { type: 'way', id: 1, nodes: [1, 2, 3, 4], tags: { highway: 'secondary', name: 'Test Rd' }, geometry: [ll(-300, -20), ll(-50, 0), ll(60, 30), ll(300, 10)] },
    { type: 'way', id: 2, nodes: [3, 5], tags: { highway: 'track' }, geometry: [ll(60, 30), ll(80, 200)] },
    { type: 'way', id: 3, nodes: [6, 7, 8, 9, 6], tags: { building: 'house', 'building:levels': '2' }, geometry: [ll(100, 100), ll(115, 100), ll(115, 112), ll(100, 112), ll(100, 100)] },
    { type: 'way', id: 4, nodes: [10, 11, 12, 13, 10], tags: { landuse: 'forest' }, geometry: [ll(-200, 60), ll(-60, 60), ll(-60, 200), ll(-200, 200), ll(-200, 60)] },
    { type: 'way', id: 5, nodes: [14, 15, 16, 17, 14], tags: { natural: 'water' }, geometry: [ll(150, -200), ll(220, -200), ll(220, -120), ll(150, -120), ll(150, -200)] },
    { type: 'way', id: 6, nodes: [18, 19], tags: { highway: 'primary', bridge: 'yes' }, geometry: [ll(-100, -150), ll(100, -150)] },
  ],
};
const osm = parseOSM(osmJson, proj);
const world = await buildWorld({ grid, rawHeights: rawHeights(), demRes: 5, osm, opts: { maxTrees: 3000 } });

test('osm parsing classifies features', () => {
  assert.equal(osm.roads.length, 3);
  assert.equal(osm.buildings.length, 1);
  assert.equal(osm.areas.length, 2);
  assert.equal(roadSpec({ highway: 'track' }).surface, 'dirt');
  assert.equal(roadSpec({ highway: 'residential', surface: 'gravel' }).surface, 'dirt');
  assert.equal(roadSpec({ highway: 'footway' }).sidewalk, true);
  assert.equal(roadSpec({ highway: 'footway', footway: 'crossing' }), null);
  assert.equal(roadSpec({ highway: 'steps' }), null);
  assert.ok(Math.abs(osm.buildings[0].height - 7.4) < 0.01);
});

test('world: terrain flattened along roads and painted', () => {
  assert.equal(world.heights.length, grid.Nx * grid.Ny);
  const road = world.roads.find((r) => r.kind === 'secondary');
  for (const [x, y, z] of road.pts.filter((_, i) => i % 10 === 5)) {
    const i = Math.round((x - grid.x0) / world.cell), j = Math.round((y - grid.y0) / world.cell);
    const k = j * grid.Nx + i;
    const th = sampleField(world.heights, world.grid, x, y);
    assert.ok(Math.abs(th - (z - 0.06)) < 0.12, `terrain ${th} vs road ${z}`);
    assert.equal(world.layers[k], 1, 'asphalt layer under road');
  }
  assert.ok(world.trees.length > 50, 'forest produces trees');
  assert.ok(world.water.length === 1);
  assert.ok(world.buildings.length === 1);
  assert.equal(world.spawn.grid.length, 12, 'full start grid');
  assert.ok(world.heights.every((v) => v >= 0 && Number.isFinite(v)));
});

test('road profile is smooth (no steps between samples)', () => {
  for (const r of world.roads) {
    for (let k = 1; k < r.pts.length; k++) {
      const d = Math.hypot(r.pts[k][0] - r.pts[k - 1][0], r.pts[k][1] - r.pts[k - 1][1]);
      const dz = Math.abs(r.pts[k][2] - r.pts[k - 1][2]);
      assert.ok(dz / Math.max(d, 0.01) < 0.35, `grade ${dz / d} too steep on ${r.kind}`);
    }
  }
});

function upwardFraction(mesh) {
  let up = 0, total = 0;
  const p = mesh.positions, I = mesh.indices;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const nz = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]);
    if (Math.abs(nz) < 1e-6) continue;
    total++;
    if (nz > 0) up++;
  }
  return up / total;
}

test('meshes: terrain and roads face up (CCW), within vertex limits', () => {
  const t = terrainMeshes(world, 4);
  assert.ok(t.length > 0);
  for (const m of t) {
    assert.ok(upwardFraction(m) > 0.999, m.name);
    assert.ok(m.positions.length / 3 <= 65535);
    assert.match(m.name, /^1(GRASS|ROAD|DIRT|SAND|ROCK)_/);
  }
  for (const m of roadMeshes(world)) assert.ok(upwardFraction(m) > 0.98, m.name);
  const all = sceneMeshes(world);
  for (const m of all) {
    assert.ok(m.positions.length / 3 <= 65535, m.name);
    assert.ok(m.indices.every((i) => i < m.positions.length / 3), m.name);
    assert.ok(m.normals.every(Number.isFinite), m.name);
  }
});

test('buildings: walls face outward', () => {
  const walls = buildingMeshes(world).find((m) => m.name.startsWith('1WALL'));
  const p = walls.positions, I = walls.indices;
  const cx = 107.5, cy = 106;
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz;
    const mx = (p[a] + p[b] + p[c]) / 3 - cx, my = (p[a + 1] + p[b + 1] + p[c + 1]) / 3 - cy;
    if (Math.hypot(nx, ny) < 1e-6) continue;
    assert.ok(nx * mx + ny * my > 0, 'outward');
  }
});

function readKN5(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = 0;
  const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
  const f32 = () => { const v = dv.getFloat32(o, true); o += 4; return v; };
  const u8 = () => dv.getUint8(o++);
  const str = () => { const n = i32(); const s = new TextDecoder().decode(buf.subarray(o, o + n)); o += n; return s; };
  assert.equal(new TextDecoder().decode(buf.subarray(0, 6)), 'sc6969');
  o = 6;
  const version = i32();
  const textures = [];
  for (let n = i32(); n > 0; n--) { i32(); const name = str(); const sz = i32(); o += sz; textures.push(name); }
  const materials = [];
  for (let n = i32(); n > 0; n--) {
    const m = { name: str(), shader: str() };
    u8(); u8(); i32();
    for (let p = i32(); p > 0; p--) { str(); f32(); o += 36; }
    for (let s = i32(); s > 0; s--) { str(); i32(); str(); }
    materials.push(m);
  }
  const node = () => {
    const cls = i32(), name = str(), kids = i32(); u8();
    const n = { cls, name, children: [] };
    if (cls === 1) { n.matrix = Array.from({ length: 16 }, f32); }
    else {
      u8(); u8(); u8();
      const vc = i32(); n.vc = vc; o += vc * 44;
      const ic = i32(); n.ic = ic; o += ic * 2;
      n.mat = i32(); i32(); f32(); f32(); o += 16; u8();
    }
    for (let k = 0; k < kids; k++) n.children.push(node());
    return n;
  };
  const root = node();
  return { version, textures, materials, root, consumed: o };
}

test('kn5: writes a parseable file that ends exactly at the last node', () => {
  const meshes = [...terrainMeshes(world, 4), ...roadMeshes(world)];
  const mats = [...new Set(meshes.map((m) => m.material))];
  const kn5 = writeKN5({
    textures: mats.map((m) => ({ name: m + '.png', data: new Uint8Array([1, 2, 3]) })),
    materials: mats.map((m) => ({ name: m, shader: 'ksPerPixel', props: { ksAmbient: 0.4, ksDiffuse: 0.6 }, samplers: { txDiffuse: m + '.png' } })),
    root: {
      type: 'dummy', name: 'track',
      children: [...meshes.map((m) => toKN5Mesh(m, mats.indexOf(m.material))), kn5Dummy('AC_START_0', [1, 2, 3], [0, 1])],
    },
  });
  const r = readKN5(kn5);
  assert.equal(r.version, 5);
  assert.equal(r.consumed, kn5.length);
  assert.equal(r.root.children.length, meshes.length + 1);
  const start = r.root.children.at(-1);
  assert.equal(start.name, 'AC_START_0');
  assert.deepEqual(start.matrix.slice(12, 15), [1, 3, 2]);
  assert.deepEqual(start.matrix.slice(8, 11), [0, 0, 1]);
});

test('kn5 mesh conversion: Y-up, clockwise when seen from above', () => {
  const [m] = terrainMeshes(world, 8);
  const k = toKN5Mesh(m, 0);
  const p = k.positions, I = k.indices;
  const a = I[0] * 3, b = I[1] * 3, c = I[2] * 3;
  const cross = (p[b] - p[a]) * (p[c + 2] - p[a + 2]) - (p[b + 2] - p[a + 2]) * (p[c] - p[a]);
  assert.ok(cross < 0);
  assert.ok(k.normals[1] > 0.5, 'normal points up (+Y)');
});

test('ter: header, payload sizes and material names', () => {
  const hq = quantizeHeights(world.heights, world.maxHeight + 10);
  const names = LAYERS.map((l) => 'x_' + l.key);
  const N = grid.Nx;
  const ter = writeTer(hq, world.layers, N, names);
  const dv = new DataView(ter.buffer);
  assert.equal(ter[0], 9);
  assert.equal(dv.getUint32(1, true), N);
  let o = 5 + N * N * 2 + N * N;
  assert.equal(dv.getUint32(o, true), names.length);
  o += 4;
  for (const n of names) {
    const len = ter[o++];
    assert.equal(new TextDecoder().decode(ter.subarray(o, o + len)), n);
    o += len;
  }
  assert.equal(o, ter.length);
});

test('png: 16-bit grayscale encodes valid zlib + chunks', async () => {
  const w = 4, h = 3;
  const px = new Uint16Array(w * h).map((_, i) => i * 5000);
  const png = await encodePNG(w, h, px, 1);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  const dv = new DataView(png.buffer);
  assert.equal(dv.getUint32(16), w);
  assert.equal(png[24], 16);
  const idatLen = dv.getUint32(33);
  const raw = inflateSync(png.subarray(41, 41 + idatLen));
  assert.equal(raw.length, h * (1 + w * 2));
  assert.equal((raw[1 + 2 * 1] << 8) | raw[2 + 2 * 1], 5000);
});

test('dae: well-formed-ish and node names never end with a digit', () => {
  const dae = writeDAE(buildingMeshes(world), { building_wall: 'w.png', building_roof: 'r.png' });
  assert.match(dae, /<up_axis>Z_UP<\/up_axis>/);
  for (const [, name] of dae.matchAll(/<node id="[^"]+" name="([^"]+)"/g)) assert.doesNotMatch(name, /\d$/);
  const opens = (dae.match(/<geometry /g) || []).length;
  const closes = (dae.match(/<\/geometry>/g) || []).length;
  assert.equal(opens, closes);
});

test('houses get pitched roofs, doors, and varied wall materials', () => {
  const ms = buildingMeshes(world);
  const mats = ms.map((m) => m.material);
  assert.ok(mats.some((m) => /^roof_(tiles|slate|shingle)$/.test(m)), mats.join());
  assert.ok(mats.includes('door'));
  const roof = ms.find((m) => /^roof_(tiles|slate|shingle)$/.test(m.material));
  assert.ok(upwardFraction(roof) > 0.99, 'roof faces up');
  const b = world.buildings[0];
  let zmax = -Infinity;
  for (let i = 2; i < roof.positions.length; i += 3) zmax = Math.max(zmax, roof.positions[i]);
  assert.ok(zmax > b.top + 1, 'ridge above eaves');
});

test('bridges get guardrails; street furniture meshes are valid', () => {
  assert.ok(world.guardrails.length >= 2, 'bridge rails on both sides');
  for (const m of [...guardrailMeshes(world), ...lampMeshes(world), ...powerMeshes(world)]) {
    assert.ok(m.positions.length / 3 <= 65535);
    assert.ok(m.indices.every((i) => i < m.positions.length / 3));
  }
});

const routeLocal = [[-280, -60], [-100, -10], [60, 30], [280, 60]];
const rgrid = makeGrid(640, 240, 2);
function rectHeights() {
  const h = new Float32Array(rgrid.Nx * rgrid.Ny);
  for (let j = 0; j < rgrid.Ny; j++) for (let i = 0; i < rgrid.Nx; i++) h[j * rgrid.Nx + i] = 100 + 10 * Math.sin(i / 40) + j * 0.05;
  return h;
}
const rworld = await buildWorld({ grid: rgrid, rawHeights: rectHeights(), demRes: 5, osm, route: routeLocal, corridor: 60, opts: { maxTrees: 500 } });

test('route mode: corridor mask, start grid behind the start gate', () => {
  assert.ok(rworld.mask);
  const inMask = rworld.mask.reduce((a, v) => a + v, 0);
  assert.ok(inMask > 0 && inMask < rgrid.Nx * rgrid.Ny * 0.8);
  assert.ok(rworld.route.length > 500);
  assert.equal(rworld.spawn.grid.length, 12);
  const gate = routeAt(rworld.route, rworld.route.startS);
  for (const g of rworld.spawn.grid) assert.ok((gate.pos[0] - g.pos[0]) * gate.dir[0] + (gate.pos[1] - g.pos[1]) * gate.dir[1] > 0);
  const t = terrainMeshes(rworld, 4);
  for (const m of t) assert.ok(upwardFraction(m) > 0.999);
});

test('beamng: rectangular grid is squared to a power of two', () => {
  const sq = squareTerrain(rworld);
  assert.equal(sq.S, 512);
  assert.ok(sq.cell >= rgrid.cell);
  assert.ok((sq.S - 1) * sq.cell >= rgrid.width - 1e-6);
  assert.equal(sq.heights.length, sq.S * sq.S);
});

test('ai line: binary layout and sane speeds', () => {
  const line = buildAiLine(rworld.route);
  assert.ok(line.every((p) => p.speed > 0 && p.speed <= 38));
  const buf = writeFastLane(line);
  const dv = new DataView(buf.buffer);
  assert.equal(dv.getInt32(0, true), 7);
  const n = dv.getInt32(4, true);
  assert.equal(n, line.length);
  const extraAt = 16 + n * 20;
  assert.equal(dv.getInt32(extraAt, true), n);
  assert.equal(buf.length, extraAt + 4 + n * 72 + 4);
  assert.ok(Math.abs(dv.getFloat32(16 + 4, true) - (line[0].pos[2] + 0.1)) < 1e-3);
});


test('png decoder reads back exactly what the encoder wrote', async () => {
  const w = 37, h = 11;
  for (const ch of [3, 4]) {
    const px = new Uint8Array(w * h * ch).map((_, i) => (i * 37 + (i >> 3) * 11) & 255);
    const out = await decodePNG(await encodePNG(w, h, px, ch));
    assert.equal(out.width, w);
    assert.equal(out.channels, ch);
    assert.deepEqual([...out.data], [...px]);
  }
});

test('png decoder handles every row filter type', async () => {
  // hand-build a 3x5 RGB image using filters 0..4, one per row
  const w = 3, h = 5, ch = 3, stride = w * ch;
  const img = new Uint8Array(stride * h).map((_, i) => (i * 53 + 7) & 255);
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const f = y;
    raw[y * (stride + 1)] = f;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? img[y * stride + x - ch] : 0, b = y ? img[(y - 1) * stride + x] : 0, c = x >= ch && y ? img[(y - 1) * stride + x - ch] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      raw[y * (stride + 1) + 1 + x] = (img[y * stride + x] - pred) & 255;
    }
  }
  const { deflateSync } = await import('node:zlib');
  const { crc32 } = await import('node:zlib');
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); Buffer.from(data).copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)) >>> 0, 8 + data.length);
    return b;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const out = await decodePNG(new Uint8Array(png));
  assert.deepEqual([...out.data], [...img]);
});

test('despike removes isolated elevation glitches but keeps real slopes', () => {
  const Nx = 64, Ny = 64;
  const h = new Float32Array(Nx * Ny);
  for (let j = 0; j < Ny; j++) for (let i = 0; i < Nx; i++) h[j * Nx + i] = 100 + i * 1.5;
  const slope = Float32Array.from(h);
  h[20 * Nx + 20] = 100 + 20 * 1.5 + 256;
  h[40 * Nx + 10] = 0;
  despike(h, Nx, Ny, 2);
  assert.ok(Math.abs(h[20 * Nx + 20] - slope[20 * Nx + 20]) < 20);
  assert.ok(Math.abs(h[40 * Nx + 10] - slope[40 * Nx + 10]) < 20);
  let changed = 0;
  for (let k = 0; k < h.length; k++) if (Math.abs(h[k] - slope[k]) > 1e-3 && k !== 20 * Nx + 20 && k !== 40 * Nx + 10) changed++;
  assert.equal(changed, 0);
});


const FAST = { backoff: [0], busyWaits: [0, 0, 0, 0] };
const BOX = [{ box: { s: 0, w: 0, n: 0.001, e: 0.001 } }];
const ok = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const bboxOf = (init) => decodeURIComponent(init.body).match(/\((-?[\d.]+),(-?[\d.]+),(-?[\d.]+),(-?[\d.]+)\)/).slice(1).map(Number);

test('map data: heavy areas are split until they fit, results merged without duplicates', async () => {
  const calls = [];
  const fake = async (url, init) => {
    const [s, w, n, e] = bboxOf(init);
    calls.push(url);
    // pretend anything bigger than 0.01° is too much for the server
    if (n - s > 0.0101) return ok({ elements: [{ type: 'way', id: 1 }], remark: 'runtime error: Query run out of memory using about 2048 MB of RAM.' });
    return ok({ elements: [{ type: 'way', id: 1 }, { type: 'node', id: Math.round(s * 1e4) * 1000 + Math.round(w * 1e4) }] });
  };
  const { elements } = await fetchOSM([{ box: { s: 0, w: 0, n: 0.04, e: 0.04 } }], { fetchImpl: fake, ...FAST });
  // 0.04 -> 0.02 -> 0.01: 16 leaf boxes, each with its own node, plus the shared way once
  assert.equal(elements.filter((e) => e.type === 'node').length, 16);
  assert.equal(elements.filter((e) => e.type === 'way').length, 1);
});

test('map data: a partial answer is never accepted', async () => {
  let n = 0;
  const fake = async () => (++n === 1
    ? ok({ elements: [{ type: 'way', id: 9 }], remark: 'runtime error: Query timed out in "query" at line 3 after 91 seconds.' })
    : ok({ elements: [{ type: 'way', id: 9 }, { type: 'way', id: 10 }] }));
  const { elements } = await fetchOSM(BOX, { fetchImpl: fake, ...FAST });
  assert.ok(n > 1, 'retried after the partial answer');
  assert.equal(elements.length, 2);
});

test('map data: a busy server is asked again instead of jumping to dead mirrors', async () => {
  const hosts = [];
  const busyThenOk = async (url) => { hosts.push(new URL(url).host); return hosts.length < 3 ? { ok: false, status: 429, text: async () => 'rate limited' } : ok({ elements: [{ type: 'node', id: 1 }] }); };
  const r = await fetchOSM(BOX, { fetchImpl: busyThenOk, ...FAST });
  assert.equal(r.elements.length, 1);
  assert.equal(new Set(hosts).size, 1, 'stayed on the same server');
});

test('map data: a server that never answers is skipped next time; a refused request is retried', async () => {
  const hang = (init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const hits = [];
  const firstHangs = async (url, init) => {
    hits.push(new URL(url).host);
    if (url.includes('overpass-api.de')) return hang(init);
    return ok({ elements: [{ type: 'node', id: 2 }] });
  };
  await fetchOSM(BOX, { fetchImpl: firstHangs, ...FAST, timeoutMs: 20 });
  hits.length = 0;
  await fetchOSM(BOX, { fetchImpl: firstHangs, ...FAST, timeoutMs: 20 });
  assert.ok(!hits.includes('overpass-api.de'), 'hung server skipped on the next request');

  // a blocked request (what a busy server looks like from a browser) is retried in place
  const seen = [];
  let n = 0;
  const refusedOnce = async (url) => {
    seen.push(new URL(url).host);
    if (++n === 1) throw new TypeError('Failed to fetch');
    return ok({ elements: [{ type: 'node', id: 3 }] });
  };
  const r = await fetchOSM([{ box: { s: 1, w: 1, n: 1.001, e: 1.001 } }], { fetchImpl: refusedOnce, ...FAST });
  assert.equal(r.elements[0].id, 3);
  assert.equal(seen[0], seen[1], 'asked the same server again');

  const allDown = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(fetchOSM(BOX, { fetchImpl: allDown, backoff: [0, 0], busyWaits: [0, 0, 0, 0] }), /Failed to fetch/);
});

test('map data: a busy error page is never mistaken for "too big"', async () => {
  let calls = 0;
  const busyPage = async () => (++calls < 3
    ? { ok: false, status: 504, text: async () => '<html>504 Gateway Timeout</html>' }
    : ok({ elements: [{ type: 'node', id: 4 }] }));
  const r = await fetchOSM([{ box: { s: 2, w: 2, n: 2.5, e: 2.5 } }], { fetchImpl: busyPage, ...FAST });
  assert.equal(r.elements.length, 1);
  assert.equal(calls, 3, 'no splitting, just waited and asked again');
});

test('map data: cached tiles are used, and a missing cache falls back to Overpass', async () => {
  const urls = [];
  const withCache = async (url) => {
    urls.push(url);
    if (url.startsWith('/api/osm/')) return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ elements: [{ type: 'way', id: 7 }] }) };
    return ok({ elements: [] });
  };
  let r = await fetchOSM([{ tile: [14, 100, 200] }], { fetchImpl: withCache, cacheUrl: '/api/osm', ...FAST });
  assert.deepEqual(urls, ['/api/osm/14/100/200']);
  assert.equal(r.elements[0].id, 7);

  // dev server without the worker: the "cache" answers with the HTML page
  urls.length = 0;
  const noCache = async (url) => {
    urls.push(url);
    if (url.startsWith('/api/osm/')) return { ok: true, status: 200, headers: { get: () => 'text/html' }, json: async () => { throw new Error('not json'); } };
    return ok({ elements: [{ type: 'way', id: 8 }] });
  };
  r = await fetchOSM([1, 2, 3, 4, 5].map((y) => ({ tile: [14, 1, y] })), { fetchImpl: noCache, cacheUrl: '/api/osm', ...FAST });
  assert.ok(urls.filter((u) => u.startsWith('/api/osm/')).length <= 2, 'stops asking a cache that is not there');
  assert.equal(r.elements[0].id, 8);

  // 413 from the cache splits the tile into its four children
  urls.length = 0;
  const heavy = async (url) => {
    urls.push(url);
    if (url === '/api/osm/14/10/10') return { ok: false, status: 413, headers: { get: () => 'application/json' }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ elements: [{ type: 'node', id: urls.length }] }) };
  };
  r = await fetchOSM([{ tile: [14, 10, 10] }], { fetchImpl: heavy, cacheUrl: '/api/osm', ...FAST });
  assert.deepEqual(urls.slice(1).sort(), ['/api/osm/15/20/20', '/api/osm/15/20/21', '/api/osm/15/21/20', '/api/osm/15/21/21']);
  assert.equal(r.elements.length, 4);
});

test('map data: areas and routes are cut into reasonable pieces', () => {
  const tiles = tileBox({ s: 35.30, w: -119.10, n: 35.45, e: -118.92 }, 2500);
  assert.ok(tiles.length >= 40 && tiles.length <= 80, `${tiles.length} tiles`);
  const line = Array.from({ length: 500 }, (_, i) => [35 + i * 0.0005, -119]);
  const pieces = routePieces(line, 6000);
  assert.ok(pieces.length >= 4);
  for (let k = 1; k < pieces.length; k++) assert.deepEqual(pieces[k][0], pieces[k - 1].at(-1), 'pieces overlap');
  assert.equal(pieces.reduce((s, p) => s + p.length - 1, 0), line.length - 1);
});

// ---- Overture tiles ---------------------------------------------------------------------
import { _test as ov } from '../src/data/overture.js';

test('overture: polygons and lines are clipped exactly to the tile', () => {
  const E = 4096;
  const ring = ov.clipRing([[-100, 100], [200, 100], [200, 300], [-100, 300]], E);
  assert.ok(ring.every(([x, y]) => x >= 0 && x <= E && y >= 0 && y <= E));
  assert.ok(ring.some(([x]) => x === 0), 'cut along the tile edge');
  const pieces = ov.clipLine([[-50, 10], [50, 10], [50, 5000], [60, 5000]], E);
  assert.equal(pieces.length, 1);
  assert.deepEqual(pieces[0][0], [0, 10]);
  assert.deepEqual(pieces[0].at(-1), [50, E]);
  // a line that leaves and re-enters becomes two pieces
  assert.equal(ov.clipLine([[10, 10], [10, -50], [20, -50], [20, 10]], E).length, 2);
});

test('overture: road pieces from neighbouring tiles are joined back together', () => {
  const a = [[0, 0], [10, 0]], b = [[10, 0], [20, 5]], c = [[20, 5], [30, 5]];
  const out = ov.chain([c, a, b]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0][0], [0, 0]);
  assert.deepEqual(out[0].at(-1), [30, 5]);
  assert.equal(ov.chain([a, [[50, 50], [60, 60]]]).length, 2, 'unrelated pieces stay apart');
});

test('overture: partial bridge ranges split a road at the right place', () => {
  const pts = [[0, 0], [100, 0]];
  const parts = ov.splitByRanges(pts, [{ values: ['is_bridge'], between: [0.25, 0.5] }]);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.map((p) => p.flags.has('is_bridge')), [false, true, false]);
  assert.deepEqual(parts[1].pts[0], [25, 0]);
  assert.deepEqual(parts[1].pts.at(-1), [50, 0]);
});

test('overture: polygon rings are grouped into outer rings and holes', () => {
  const outer = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
  const hole = [[2, 2], [2, 8], [8, 8], [8, 2], [2, 2]];
  const second = [[20, 0], [30, 0], [30, 10], [20, 10], [20, 0]];
  const polys = ov.classifyRings([outer, hole, second]);
  assert.equal(polys.length, 2);
  assert.equal(polys[0].length, 2);
});

// ---- street details ------------------------------------------------------------------------
test('street details: lights beside the road facing traffic, signs, crossings, kerbs, shopfronts', async () => {
  const g = makeGrid(600, 600, 2);
  const flat = new Float32Array(g.Nx * g.Ny).fill(50);
  // a plus-shaped junction with a signal, a stop sign and a crossing, in a block of shops
  const shops = [];
  for (let i = 0; i < 12; i++) for (const sy of [1, -1]) {
    const x0 = -150 + i * 22, y0 = sy * 20;
    shops.push({ id: i * 2 + (sy > 0 ? 1 : 0), ring: [[x0, y0], [x0 + 18, y0], [x0 + 18, y0 + sy * 15], [x0, y0 + sy * 15], [x0, y0]].map(([x, y]) => [x, y]), height: 9, kind: 'retail' });
  }
  const road = (id, pts, extra = {}) => ({ id, nodes: [`${id}a`, 'J'], pts, kind: 'secondary', width: 9, lanes: 2, oneway: false, prio: 7, surface: 'asphalt', bridge: false, tunnel: false, layer: 0, name: '', ...extra });
  const data = {
    roads: [road(1, [[-250, 0], [0, 0]]), road(2, [[0, 0], [250, 0]]), road(3, [[0, -250], [0, 0]]), road(4, [[0, 0], [0, 250]]),
      { ...road(5, [[-200, 6], [200, 6]]), kind: 'footway', width: 1.8, prio: 0, sidewalk: true, nodes: ['s1', 's2'] }],
    buildings: shops, areas: [], waterways: [], rails: [], barriers: [{ kind: 'fence', pts: [[100, 100], [140, 100]] }],
    trees: [], lamps: [], power: [], signals: [[0, 0]], stops: [[0, -40]], crossings: [[-60, 0]],
  };
  const w = await buildWorld({ grid: g, rawHeights: flat, demRes: 5, osm: data, opts: { trees: false } });
  assert.equal(w.signals.length, 4, 'one pole per approach on two two-way roads');
  for (const s of w.signals) {
    const inRoad = Math.abs(s.y) < 4.5 + 0.5 && Math.abs(s.x) < 250 || Math.abs(s.x) < 4.5 + 0.5 && Math.abs(s.y) < 250;
    assert.ok(!inRoad, `pole at ${s.x.toFixed(1)},${s.y.toFixed(1)} is in a road`);
    // the arm reaches back over the road the pole faces
    assert.ok(Math.abs(s.ax * s.fy - s.ay * s.fx) > 0.9, 'arm across the traffic direction');
  }
  assert.equal(w.stops.length, 1);
  assert.ok(w.stops[0].fy < 0, 'stop sign on the approach from the south faces south, toward the driver');
  assert.equal(w.crosswalks.length, 1);
  assert.ok(w.roads.some((r) => r.curb), 'kerbs in a built-up street');
  assert.ok(w.roads.some((r) => r.sidewalk && r.pts[0][2] > r.pts[0][2] - 1), 'sidewalk kept');
  assert.ok(w.buildings.some((b) => b.storefront), 'shopfronts on retail buildings');
  const ms = sceneMeshes(w);
  for (const mat of ['signal_head', 'stop_sign', 'curb', 'sidewalk', 'fence_wood']) assert.ok(ms.some((m) => m.material === mat), mat);
  assert.ok(ms.some((m) => m.material.startsWith('storefront_')), 'storefront walls');
  // kerbs stop at the junction: none inside the crossing road's carriageway
  const kerb = ms.find((m) => m.material === 'curb');
  for (let i = 0; i < kerb.positions.length; i += 3) {
    const x = kerb.positions[i], y = kerb.positions[i + 1];
    assert.ok(!(Math.abs(x) < 4.4 && Math.abs(y) < 4.4), `kerb in the junction at ${x.toFixed(1)},${y.toFixed(1)}`);
  }
});

test('kn5: texture v is flipped for DirectX', () => {
  const m = { name: 'q', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), uvs: new Float32Array([0, 0, 1, 0.25, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  const k = toKN5Mesh(m, 0);
  assert.deepEqual([...k.uvs], [0, 1, 1, 0.75, 0, 0]);
});
