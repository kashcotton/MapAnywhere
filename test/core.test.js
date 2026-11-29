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
import { parseOSM, roadSpec } from '../src/data/osm.js';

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
  assert.equal(roadSpec({ highway: 'footway' }), null);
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
