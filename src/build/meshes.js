import earcut from 'earcut';
import { LAYERS, L } from './world.js';
import { polygonArea } from './raster.js';

const VLIMIT = 65000;

export class MeshSet {
  constructor(name, material, surface = null) {
    this.name = name;
    this.material = material;
    this.surface = surface;
    this.meshes = [];
    this._next();
  }
  _next() {
    this.cur = { p: [], uv: [], idx: [] };
    this.meshes.push(this.cur);
  }
  reserve(n) {
    if (this.cur.p.length / 3 + n > VLIMIT) this._next();
    return this.cur.p.length / 3;
  }
  v(x, y, z, u = 0, w = 0) {
    this.cur.p.push(x, y, z);
    this.cur.uv.push(u, w);
  }
  tri(a, b, c) { this.cur.idx.push(a, b, c); }
  finish() {
    return this.meshes
      .filter((m) => m.idx.length)
      .map((m, i, arr) => {
        const positions = new Float32Array(m.p);
        const indices = new Uint32Array(m.idx);
        return {
          name: arr.length > 1 ? `${this.name}_${i}` : this.name,
          material: this.material,
          surface: this.surface,
          positions,
          uvs: new Float32Array(m.uv),
          indices,
          normals: computeNormals(positions, indices),
        };
      });
  }
}

export function computeNormals(p, idx) {
  const n = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { n[k] += nx; n[k + 1] += ny; n[k + 2] += nz; }
  }
  for (let k = 0; k < n.length; k += 3) {
    const l = Math.hypot(n[k], n[k + 1], n[k + 2]) || 1;
    n[k] /= l; n[k + 1] /= l; n[k + 2] /= l;
    if (l === 1 && n[k + 2] === 0) n[k + 2] = 1;
  }
  return n;
}

export function ribbon(set, pts, cols, vScale, lift = 0) {
  if (pts.length < 2) return;
  const n = pts.length;
  const base = set.reserve(n * cols.length);
  let dist = 0;
  for (let k = 0; k < n; k++) {
    if (k > 0) dist += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
    const a = pts[Math.max(0, k - 1)], b = pts[Math.min(n - 1, k + 1)];
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    dx /= l; dy /= l;
    let miter = 1;
    if (k > 0 && k < n - 1) {
      const sx = pts[k][0] - pts[k - 1][0], sy = pts[k][1] - pts[k - 1][1];
      const sl = Math.hypot(sx, sy) || 1;
      const c = (dx * sx + dy * sy) / sl;
      miter = 1 / Math.max(0.5, c);
    }
    const nx = -dy * miter, ny = dx * miter;
    const [x, y, z] = pts[k];
    for (const c of cols) set.v(x + nx * c.o, y + ny * c.o, z + lift + (c.dz || 0), c.u, dist / vScale);
  }
  const C = cols.length;
  const s = base;
  for (let k = 0; k < n - 1; k++) {
    for (let c = 0; c < C - 1; c++) {
      const A = s + k * C + c, B = A + 1, D = A + C, Cc = D + 1;
      set.tri(A, Cc, B);
      set.tri(A, D, Cc);
    }
  }
}

function cumulative(pts) {
  const acc = [0];
  for (let k = 1; k < pts.length; k++) acc.push(acc[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]));
  return acc;
}

function subPolyline(pts, acc, d0, d1) {
  const out = [];
  const lerp = (k, d) => {
    const t = (d - acc[k]) / (acc[k + 1] - acc[k] || 1);
    const a = pts[k], b = pts[k + 1];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
  for (let k = 0; k < pts.length - 1; k++) {
    if (acc[k + 1] < d0 || acc[k] > d1) continue;
    if (!out.length) out.push(acc[k] >= d0 ? pts[k] : lerp(k, d0));
    if (acc[k + 1] <= d1) out.push(pts[k + 1]);
    else { out.push(lerp(k, d1)); break; }
  }
  return out;
}

export function roadMeshes(world) {
  const asphalt = new MeshSet('1ROAD_asphalt', 'road_asphalt', 'ROAD');
  const dirt = new MeshSet('1DIRT_road', 'road_dirt', 'DIRT');
  const lines = new MeshSet('road_lines', 'road_marking', null);
  const walk = new MeshSet('1ROAD_sidewalk', 'sidewalk', 'ROAD');
  const curb = new MeshSet('1ROAD_curb', 'curb', 'ROAD');
  for (const r of world.roads) {
    const w = r.width / 2;
    const lift = 0.03 + r.prio * 0.004;
    if (r.sidewalk) {
      ribbon(walk, r.pts, [{ o: -w - 0.25, dz: -0.3, u: 0 }, { o: -w, u: 0.05 }, { o: w, u: 0.95 }, { o: w + 0.25, dz: -0.3, u: 1 }], 1.5, 0.02);
      continue;
    }
    if (r.curb) {
      // kerb stone along each edge: a 15 cm step up and a 30 cm top, in runs that stop at junctions
      for (const s of [-1, 1]) {
        const cols = [{ o: s * (w - 0.02), u: 0 }, { o: s * w, dz: 0.15, u: 0.3 }, { o: s * (w + 0.3), dz: 0.15, u: 0.7 }, { o: s * (w + 0.32), dz: -0.2, u: 1 }];
        for (const [a, b] of r.curb[s] || []) ribbon(curb, r.pts.slice(a, b + 1), s > 0 ? cols : cols.slice().reverse(), 1, lift);
      }
    }
    const skirtOut = 1.0, skirtDown = r.bridge ? 0.6 : 0.45;
    const cols = [
      { o: -w - skirtOut, dz: -skirtDown, u: 0 },
      { o: -w, u: 0.02 },
      { o: 0, u: 0.5 },
      { o: w, u: 0.98 },
      { o: w + skirtOut, dz: -skirtDown, u: 1 },
    ];
    ribbon(r.surface === 'dirt' ? dirt : asphalt, r.pts, cols, r.surface === 'dirt' ? 6 : 10, lift);

    if (r.surface !== 'asphalt' || r.prio < 3 || r.width < 4.5) continue;
    const acc = cumulative(r.pts);
    const total = acc[acc.length - 1];
    const t0 = r.joinStart ? Math.min(8, r.width + 1) : 0.5;
    const t1 = total - (r.joinEnd ? Math.min(8, r.width + 1) : 0.5);
    if (t1 - t0 < 4) continue;
    const ml = lift + 0.012;
    const stripe = (off, dash, gap, hw = 0.06) => {
      const cols2 = [{ o: off - hw, u: 0 }, { o: off + hw, u: 1 }];
      if (!gap) { ribbon(lines, subPolyline(r.pts, acc, t0, t1), cols2, 4, ml); return; }
      for (let d = t0; d < t1; d += dash + gap) ribbon(lines, subPolyline(r.pts, acc, d, Math.min(t1, d + dash)), cols2, 4, ml);
    };
    const lanes = Math.max(1, Math.min(6, r.lanes));
    if (!r.oneway && lanes >= 2) stripe(0, 3, 6);
    if (r.oneway && lanes >= 2) for (let k = 1; k < lanes; k++) stripe(-w + (2 * w * k) / lanes, 3, 9);
    if (r.prio >= 6) { stripe(-w + 0.35, 0, 0, 0.08); stripe(w - 0.35, 0, 0, 0.08); }
  }
  return [...asphalt.finish(), ...dirt.finish(), ...lines.finish(), ...walk.finish(), ...curb.finish()];
}

export function railMeshes(world) {
  const set = new MeshSet('rail', 'rail_track', null);
  for (const r of world.rails) {
    ribbon(set, r.pts, [
      { o: -2.4, dz: -0.5, u: 0 }, { o: -1.5, u: 0.08 }, { o: 1.5, u: 0.92 }, { o: 2.4, dz: -0.5, u: 1 },
    ], 2.4, 0);
  }
  return set.finish();
}

export function waterMeshes(world) {
  const set = new MeshSet('water', 'water', null);
  for (const w of world.water) {
    const flat = [], holes = [];
    for (const ring of w.rings) {
      if (flat.length) holes.push(flat.length / 2);
      for (let k = 0; k < ring.length - 1; k++) flat.push(ring[k][0], ring[k][1]);
    }
    const tris = earcut(flat, holes);
    if (!tris.length) continue;
    const nv = flat.length / 2;
    const base = set.reserve(nv);
    for (let k = 0; k < nv; k++) set.v(flat[2 * k], flat[2 * k + 1], w.z, flat[2 * k] / 20, flat[2 * k + 1] / 20);
    for (let t = 0; t < tris.length; t += 3) addTriCCW(set, flat, base, tris[t], tris[t + 1], tris[t + 2]);
  }
  for (const r of world.rivers) {
    const w = r.width / 2 + 0.8;
    ribbon(set, r.pts, [{ o: -w, u: 0 }, { o: w, u: 1 }], 20, 0);
  }
  return set.finish();
}

function addTriCCW(set, flat, base, a, b, c) {
  const ax = flat[2 * a], ay = flat[2 * a + 1];
  const cross = (flat[2 * b] - ax) * (flat[2 * c + 1] - ay) - (flat[2 * b + 1] - ay) * (flat[2 * c] - ax);
  if (cross >= 0) set.tri(base + a, base + b, base + c);
  else set.tri(base + a, base + c, base + b);
}

function triFacing(set, A, B, C, n, uv = null) {
  const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
  const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
  const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
  if (cx * n[0] + cy * n[1] + cz * n[2] < 0) { [B, C] = [C, B]; if (uv) uv = [uv[0], uv[2], uv[1]]; }
  const s = set.reserve(3);
  const pts = [A, B, C];
  for (let i = 0; i < 3; i++) {
    const P = pts[i];
    const t = uv ? uv[i] : [P[0] / 3, P[1] / 3];
    set.v(P[0], P[1], P[2], t[0], t[1]);
  }
  set.tri(s, s + 1, s + 2);
}

function quadFacing(set, A, B, C, D, n, uvs) {
  triFacing(set, A, B, C, n, uvs && [uvs[0], uvs[1], uvs[2]]);
  triFacing(set, A, C, D, n, uvs && [uvs[0], uvs[2], uvs[3]]);
}

function obb(ring) {
  let best = null;
  for (let k = 0; k < ring.length - 1; k++) {
    let ux = ring[k + 1][0] - ring[k][0], uy = ring[k + 1][1] - ring[k][1];
    const l = Math.hypot(ux, uy);
    if (l < 0.5) continue;
    ux /= l; uy /= l;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [x, y] of ring) {
      const pu = x * ux + y * uy, pv = -x * uy + y * ux;
      u0 = Math.min(u0, pu); u1 = Math.max(u1, pu); v0 = Math.min(v0, pv); v1 = Math.max(v1, pv);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (!best || area < best.area) {
      const cu = (u0 + u1) / 2, cv = (v0 + v1) / 2;
      best = { area, c: [cu * ux - cv * uy, cu * uy + cv * ux], u: [ux, uy], v: [-uy, ux], a: (u1 - u0) / 2, b: (v1 - v0) / 2 };
    }
  }
  if (best && best.a < best.b) best = { ...best, u: best.v, v: [-best.v[1], best.v[0]], a: best.b, b: best.a };
  return best;
}

function isConvex(ring) {
  let sign = 0;
  const n = ring.length - 1;
  for (let k = 0; k < n; k++) {
    const a = ring[k], b = ring[(k + 1) % n], c = ring[(k + 2) % n];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-6) continue;
    const sg = Math.sign(cr);
    if (sign && sg !== sign) return false;
    sign = sg;
  }
  return true;
}

export function buildingMeshes(world) {
  const sets = new Map();
  const set = (mat, physical) => {
    const key = mat;
    if (!sets.has(key)) sets.set(key, new MeshSet(physical ? `1WALL_${mat}` : `bld_${mat}`, mat, physical ? 'WALL' : null));
    return sets.get(key);
  };
  for (const b of world.buildings) {
    let ring = b.ring;
    if (polygonArea(ring) < 0) ring = ring.slice().reverse();
    const nEdges = ring.length - 1;
    const walls = set(b.wall, true);
    const floorH = b.house ? 2.9 : 3.3;
    const shop = b.storefront ? set(b.storefront, true) : null;
    // shop band runs from the ground to 4 m above the highest ground under the building
    const split = shop ? Math.min(b.top - 1, (b.groundHi ?? b.base) + 4) : b.base;
    const vTop = Math.max(1, Math.round((b.top - split) / floorH));
    let u = 0;
    let longest = null;
    const quad = (m, px, py, qx, qy, z0, z1, u0, u1, v0, v1) => {
      const s = m.reserve(4);
      m.v(px, py, z0, u0, v0);
      m.v(qx, qy, z0, u1, v0);
      m.v(qx, qy, z1, u1, v1);
      m.v(px, py, z1, u0, v1);
      m.tri(s, s + 1, s + 2);
      m.tri(s, s + 2, s + 3);
    };
    for (let k = 0; k < nEdges; k++) {
      const [px, py] = ring[k], [qx, qy] = ring[k + 1];
      const len = Math.hypot(qx - px, qy - py);
      if (len < 0.05) continue;
      if (!longest || len > longest.len) longest = { k, len };
      const u1 = u + Math.max(1, Math.round(len / 3.5));
      if (shop) {
        // the shop texture's bottom row is the pavement line, so stretch only the top
        quad(shop, px, py, qx, qy, b.base, split, u / 1.6, u1 / 1.6, 0, 1);
        quad(walls, px, py, qx, qy, split, b.top, u, u1, 0, vTop);
      } else {
        quad(walls, px, py, qx, qy, b.base, b.top, u, u1, 0, vTop);
      }
      u = u1;
    }
    const roofSet = set(b.roof, false);
    const box = b.house ? obb(ring) : null;
    const area = Math.abs(polygonArea(ring));
    if (box && area / (4 * box.a * box.b) > 0.82) {
      const t = Math.tan(b.pitch), ov = 0.35;
      const { c, u: U, v: V, a: A, b: B } = box;
      const ridge = b.top + B * t, eave = b.top - ov * t;
      const P = (su, sv, z) => [c[0] + U[0] * su + V[0] * sv, c[1] + U[1] * su + V[1] * sv, z];
      const R1 = P(-A - ov, 0, ridge), R2 = P(A + ov, 0, ridge);
      for (const sg of [1, -1]) {
        const E1 = P(-A - ov, sg * (B + ov), eave), E2 = P(A + ov, sg * (B + ov), eave);
        const n = [V[0] * sg * t, V[1] * sg * t, 1];
        const w = (B + ov) / Math.cos(b.pitch) / 2.5, L2 = (2 * A + 2 * ov) / 2.5;
        quadFacing(roofSet, E1, E2, R2, R1, n, [[0, 0], [L2, 0], [L2, w], [0, w]]);
      }
      for (const sg of [1, -1]) {
        const n = [U[0] * sg, U[1] * sg, 0];
        const g1 = P(sg * A, B, b.top), g2 = P(sg * A, -B, b.top), g3 = P(sg * A, 0, ridge);
        triFacing(walls, g1, g2, g3, n, [[0, vTop], [B / 1.75, vTop], [B / 3.5, vTop + (B * t) / floorH]]);
      }
    } else if (b.house && isConvex(ring) && nEdges <= 12) {
      let cx = 0, cy = 0;
      for (let k = 0; k < nEdges; k++) { cx += ring[k][0]; cy += ring[k][1]; }
      cx /= nEdges; cy /= nEdges;
      let rMin = Infinity;
      for (let k = 0; k < nEdges; k++) rMin = Math.min(rMin, Math.hypot(ring[k][0] - cx, ring[k][1] - cy));
      const apex = [cx, cy, b.top + Math.min(6, rMin * Math.tan(b.pitch) * 0.8)];
      for (let k = 0; k < nEdges; k++) {
        const p = [ring[k][0], ring[k][1], b.top], q = [ring[k + 1][0], ring[k + 1][1], b.top];
        triFacing(roofSet, p, q, apex, [0, 0, 1]);
      }
    } else {
      const flatSet = set(b.house ? b.roof : 'roof_flat', false);
      const flat = [];
      for (let k = 0; k < nEdges; k++) flat.push(ring[k][0], ring[k][1]);
      const tris = earcut(flat);
      const s = flatSet.reserve(nEdges);
      for (let k = 0; k < nEdges; k++) flatSet.v(flat[2 * k], flat[2 * k + 1], b.top, flat[2 * k] / 6, flat[2 * k + 1] / 6);
      for (let t = 0; t < tris.length; t += 3) addTriCCW(flatSet, flat, s, tris[t], tris[t + 1], tris[t + 2]);
    }
    if (b.door && !shop && longest && longest.len > 3) {
      const [px, py] = ring[longest.k], [qx, qy] = ring[longest.k + 1];
      const dx = (qx - px) / longest.len, dy = (qy - py) / longest.len;
      const nx = dy, ny = -dx;
      const mx = (px + qx) / 2 + nx * 0.04, my = (py + qy) / 2 + ny * 0.04;
      const hw = b.house ? 0.5 : 0.95, hh = b.house ? 2.1 : 2.4;
      const z0 = b.base + 0.4;
      const doors = set('door', false);
      quadFacing(doors,
        [mx - dx * hw, my - dy * hw, z0], [mx + dx * hw, my + dy * hw, z0],
        [mx + dx * hw, my + dy * hw, z0 + hh], [mx - dx * hw, my - dy * hw, z0 + hh],
        [nx, ny, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
    }
  }
  return [...sets.values()].flatMap((s) => s.finish());
}

function box(set, x, y, z, hx, hy, hz, dir = [1, 0]) {
  const [ux, uy] = dir, vx = -uy, vy = ux;
  const P = (a, b, c) => [x + ux * a * hx + vx * b * hy, y + uy * a * hx + vy * b * hy, z + c * hz];
  const faces = [
    [[1, -1, 0], [1, 1, 0], [1, 1, 1], [1, -1, 1], [ux, uy, 0]],
    [[-1, 1, 0], [-1, -1, 0], [-1, -1, 1], [-1, 1, 1], [-ux, -uy, 0]],
    [[1, 1, 0], [-1, 1, 0], [-1, 1, 1], [1, 1, 1], [vx, vy, 0]],
    [[-1, -1, 0], [1, -1, 0], [1, -1, 1], [-1, -1, 1], [-vx, -vy, 0]],
    [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1], [0, 0, 1]],
  ];
  for (const [a, b, c, d, n] of faces) quadFacing(set, P(...a), P(...b), P(...c), P(...d), n, [[0, 0], [1, 0], [1, 1], [0, 1]]);
}

export function guardrailMeshes(world) {
  const beam = new MeshSet('1WALL_guardrail', 'guardrail', 'WALL');
  const posts = new MeshSet('guardrail_posts', 'guardrail_post', null);
  for (const g of world.guardrails) {
    if (g.pts.length < 2) continue;
    ribbon(beam, g.pts, [{ o: 0, dz: 0.42, u: 0 }, { o: 0, dz: 0.8, u: 1 }], 4, 0);
    ribbon(beam, g.pts, [{ o: 0, dz: 0.8, u: 1 }, { o: 0, dz: 0.42, u: 0 }], 4, 0);
    let acc = 0;
    for (let k = 1; k < g.pts.length; k++) {
      const [ax, ay] = g.pts[k - 1], [bx, by, bz] = g.pts[k];
      const d = Math.hypot(bx - ax, by - ay);
      acc += d;
      if (acc < 3.8) continue;
      acc = 0;
      box(posts, bx, by, bz - 0.3, 0.06, 0.08, 1.05, [(bx - ax) / (d || 1), (by - ay) / (d || 1)]);
    }
  }
  return [...beam.finish(), ...posts.finish()];
}

export function lampMeshes(world) {
  const poles = new MeshSet('lamp_poles', 'lamp_pole', null);
  const heads = new MeshSet('lamp_heads', 'lamp_glow', null);
  for (const [x, y, z, dx, dy] of world.lamps) {
    const d = Math.hypot(dx, dy) > 0.1 ? [dx, dy] : [1, 0];
    prism(poles, x, y, z - 0.2, 0.09, 8.2, 6, 0);
    box(poles, x + d[0] * 0.9, y + d[1] * 0.9, z + 7.85, 0.95, 0.04, 0.08, d);
    box(heads, x + d[0] * 1.75, y + d[1] * 1.75, z + 7.72, 0.32, 0.14, 0.12, d);
  }
  return [...poles.finish(), ...heads.finish()];
}

export function powerMeshes(world) {
  const wood = new MeshSet('power_poles', 'pole_wood', null);
  const steel = new MeshSet('power_towers', 'pole_steel', null);
  const wires = new MeshSet('power_wires', 'wire', null);
  for (const line of world.powerLines) {
    const tower = line.kind === 'line';
    const H = tower ? 26 : 9.5, arm = tower ? 5 : 0.85;
    const P = line.poles;
    const tops = [];
    for (let k = 0; k < P.length; k++) {
      const a = P[Math.max(0, k - 1)], b = P[Math.min(P.length - 1, k + 1)];
      let dx = b[0] - a[0], dy = b[1] - a[1];
      const l = Math.hypot(dx, dy) || 1;
      dx /= l; dy /= l;
      const [x, y, z] = P[k];
      const across = [-dy, dx];
      if (tower) {
        prism(steel, x, y, z - 0.3, 2.2, H, 4, Math.atan2(dy, dx) + Math.PI / 4);
        box(steel, x, y, z + H - 3.4, arm, 0.35, 0.5, across);
      } else {
        prism(wood, x, y, z - 0.5, 0.14, H + 0.5, 6, 0);
        box(wood, x, y, z + H - 0.6, arm, 0.06, 0.1, across);
      }
      const zt = z + H - (tower ? 3.3 : 0.45);
      tops.push([-1, 0, 1].map((o) => [x + across[0] * o * arm * 0.85, y + across[1] * o * arm * 0.85, zt]));
    }
    for (let k = 1; k < tops.length; k++) {
      for (let w = 0; w < 3; w++) {
        const a = tops[k - 1][w], b = tops[k][w];
        const span = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (span > 600 || span < 1) continue;
        const sag = span * (tower ? 0.035 : 0.025);
        const n = Math.max(4, Math.min(16, Math.round(span / 12)));
        const pts = [];
        for (let s = 0; s <= n; s++) {
          const t = s / n;
          pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t - sag * 4 * t * (1 - t)]);
        }
        const r = tower ? 0.05 : 0.025;
        ribbon(wires, pts, [{ o: 0, dz: -r, u: 0 }, { o: 0, dz: r, u: 1 }], 10, 0);
        ribbon(wires, pts, [{ o: -r, u: 0 }, { o: r, u: 1 }], 10, 0);
      }
    }
  }
  return [...wood.finish(), ...steel.finish(), ...wires.finish()];
}

export function treeMeshes(world) {
  const bark = new MeshSet('tree_trunks', 'tree_bark', null);
  const leaves = new MeshSet('tree_leaves', 'tree_leaves', null);
  const conif = new MeshSet('tree_conifers', 'tree_conifer', null);
  for (const [x, y, z, h, isConifer, rot, crown = h * 0.3] of world.trees) {
    const tr = Math.max(0.15, h * 0.02), th = h * (isConifer ? 0.2 : 0.45);
    prism(bark, x, y, z, tr, th, 4, rot);
    if (isConifer) {
      cone(conif, x, y, z + h * 0.12, crown, h * 0.62, 8, rot);
      cone(conif, x, y, z + h * 0.42, crown * 0.68, h * 0.58, 8, rot + 0.4);
    } else {
      const rv = Math.min(crown, h * 0.3);
      blob(leaves, x, y, z + h - rv, crown, rv, rot);
    }
  }
  return [...bark.finish(), ...leaves.finish(), ...conif.finish()];
}

function prism(set, x, y, z, r, h, sides, rot) {
  const s = set.reserve(sides * 2);
  for (let k = 0; k < sides; k++) {
    const a = rot + (k / sides) * Math.PI * 2;
    set.v(x + Math.cos(a) * r, y + Math.sin(a) * r, z, k / sides, 0);
    set.v(x + Math.cos(a) * r * 0.7, y + Math.sin(a) * r * 0.7, z + h, k / sides, 1);
  }
  for (let k = 0; k < sides; k++) {
    const a = s + 2 * k, b = s + 2 * ((k + 1) % sides);
    set.tri(a, b, b + 1);
    set.tri(a, b + 1, a + 1);
  }
}

function cone(set, x, y, z, r, h, sides, rot) {
  const s = set.reserve(sides + 2);
  for (let k = 0; k < sides; k++) {
    const a = rot + (k / sides) * Math.PI * 2;
    set.v(x + Math.cos(a) * r, y + Math.sin(a) * r, z, k / sides, 0);
  }
  set.v(x, y, z + h, 0.5, 1);
  set.v(x, y, z, 0.5, 0);
  const apex = s + sides, bottom = s + sides + 1;
  for (let k = 0; k < sides; k++) {
    const a = s + k, b = s + ((k + 1) % sides);
    set.tri(a, b, apex);
    set.tri(a, bottom, b);
  }
}

function blob(set, x, y, z, rh, rv, rot) {
  const sides = 7, rings = [-0.55, 0.15, 0.75];
  const s = set.reserve(sides * rings.length + 2);
  for (const lat of rings) {
    const rr = Math.cos(lat * 1.3);
    for (let k = 0; k < sides; k++) {
      const a = rot + (k / sides) * Math.PI * 2 + lat;
      set.v(x + Math.cos(a) * rh * rr, y + Math.sin(a) * rh * rr, z + Math.sin(lat * 1.3) * rv, k / sides, lat);
    }
  }
  const bot = s + sides * rings.length, top = bot + 1;
  set.v(x, y, z - rv, 0.5, 0);
  set.v(x, y, z + rv, 0.5, 1);
  for (let r = 0; r < rings.length - 1; r++) {
    for (let k = 0; k < sides; k++) {
      const a = s + r * sides + k, b = s + r * sides + ((k + 1) % sides);
      set.tri(a, b, b + sides);
      set.tri(a, b + sides, a + sides);
    }
  }
  for (let k = 0; k < sides; k++) {
    set.tri(s + ((k + 1) % sides), s + k, bot);
    const t0 = s + (rings.length - 1) * sides;
    set.tri(t0 + k, t0 + ((k + 1) % sides), top);
  }
}

export function terrainMeshes(world, spacing, { mode = 'layers', chunkCells = 128 } = {}) {
  const { heights: h, layers, roadExcess, grid, mask } = world;
  const { Nx, Ny } = grid;
  const step = Math.max(1, Math.round(spacing / grid.cell));
  const Mx = Math.floor((Nx - 1) / step) + 1, My = Math.floor((Ny - 1) / step) + 1;
  const sp = step * grid.cell;
  // keep coarse terrain below the road surface
  const ch = new Float32Array(Mx * My);
  const r = Math.ceil(step / 2);
  for (let J = 0; J < My; J++) {
    for (let I = 0; I < Mx; I++) {
      const i = I * step, j = J * step, k = j * Nx + i;
      let z = h[k];
      if (step > 1 && roadExcess[k] < sp + 1) {
        for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
          const ii = i + di, jj = j + dj;
          if (ii >= 0 && jj >= 0 && ii < Nx && jj < Ny) z = Math.min(z, h[jj * Nx + ii]);
        }
        z -= 0.08;
      }
      ch[J * Mx + I] = z;
    }
  }
  const out = [];
  const nCx = Math.ceil((Mx - 1) / chunkCells), nCy = Math.ceil((My - 1) / chunkCells);
  const chunkSize = chunkCells * sp;
  for (let cj = 0; cj < nCy; cj++) {
    for (let ci = 0; ci < nCx; ci++) {
      const I0 = ci * chunkCells, J0 = cj * chunkCells;
      const I1 = Math.min(Mx - 1, I0 + chunkCells), J1 = Math.min(My - 1, J0 + chunkCells);
      const groups = new Map();
      const cx0 = grid.x0 + I0 * sp, cy0 = grid.y0 + J0 * sp;
      const chunkId = cj * nCx + ci;
      for (let J = J0; J < J1; J++) {
        for (let I = I0; I < I1; I++) {
          const fi = Math.min(Nx - 1, I * step + (step >> 1)), fj = Math.min(Ny - 1, J * step + (step >> 1));
          if (mask && !mask[fj * Nx + fi]) continue;
          const layer = layers[fj * Nx + fi];
          let g = groups.get(layer);
          if (!g) { g = { remap: new Map(), p: [], uv: [], idx: [] }; groups.set(layer, g); }
          const vid = (II, JJ) => {
            const key = JJ * Mx + II;
            let id = g.remap.get(key);
            if (id === undefined) {
              id = g.p.length / 3;
              g.remap.set(key, id);
              const x = grid.x0 + II * sp, y = grid.y0 + JJ * sp;
              g.p.push(x, y, ch[key]);
              if (mode === 'satellite') g.uv.push((x - cx0) / chunkSize, (y - cy0) / chunkSize);
              else g.uv.push(x / 8, y / 8);
            }
            return id;
          };
          const a = vid(I, J), b = vid(I + 1, J), c = vid(I + 1, J + 1), d = vid(I, J + 1);
          g.idx.push(a, b, c, a, c, d);
        }
      }
      for (const [layer, g] of groups) {
        const L_ = LAYERS[layer];
        const positions = new Float32Array(g.p);
        const indices = new Uint32Array(g.idx);
        out.push({
          name: `1${L_.ac}_terrain_${chunkId}_${L_.key}`,
          material: mode === 'satellite' ? `sat_${chunkId}` : `terrain_${L_.key}`,
          surface: L_.ac,
          positions,
          uvs: new Float32Array(g.uv),
          indices,
          normals: computeNormals(positions, indices),
          chunk: { id: chunkId, x0: cx0, y0: cy0, size: chunkSize },
        });
      }
    }
  }
  return out;
}

export function streetMeshes(world) {
  const poles = new MeshSet('signal_poles', 'signal_pole', null);
  const heads = new MeshSet('signal_heads', 'signal_head', null);
  const posts = new MeshSet('sign_posts', 'sign_post', null);
  const signs = new MeshSet('stop_signs', 'stop_sign', null);
  const zebra = new MeshSet('crosswalks', 'road_marking', null);
  const fence = new MeshSet('1WALL_fence', 'fence_wood', 'WALL');
  const wall = new MeshSet('1WALL_garden_wall', 'garden_wall', 'WALL');
  const hedge = new MeshSet('hedges', 'tree_leaves', null);

  for (const s of world.signals || []) {
    prism(poles, s.x, s.y, s.z - 0.3, 0.13, 6.4, 8, 0);
    box(poles, s.x + (s.ax * s.arm) / 2, s.y + (s.ay * s.arm) / 2, s.z + 5.75, s.arm / 2, 0.07, 0.09, [s.ax, s.ay]);
    // two heads hang from the arm, facing oncoming traffic
    for (const f of [0.55, 0.95]) box(heads, s.x + s.ax * s.arm * f, s.y + s.ay * s.arm * f, s.z + 4.6, 0.17, 0.2, 1.1, [s.fx, s.fy]);
  }

  for (const s of world.stops || []) {
    prism(posts, s.x, s.y, s.z - 0.3, 0.035, 2.5, 6, 0);
    const cz = s.z + 2.05, r = 0.38;
    const rx = -s.fy, ry = s.fx;
    // octagon: triangles (centre, k, k+1) face along (fx, fy), toward the driver
    const disc = (set, shift, uvs) => {
      const c = set.reserve(9);
      const ox = s.x + s.fx * shift, oy = s.y + s.fy * shift;
      set.v(ox, oy, cz, 0.5, 0.5);
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        set.v(ox + rx * Math.cos(a) * r, oy + ry * Math.cos(a) * r, cz + Math.sin(a) * r, uvs ? 0.5 + Math.cos(a) * 0.5 : 0.5, uvs ? 0.5 + Math.sin(a) * 0.5 : 0.5);
      }
      return c;
    };
    const f = disc(signs, 0.02, true);
    for (let k = 0; k < 8; k++) signs.tri(f, f + 1 + k, f + 1 + ((k + 1) % 8));
    const b = disc(posts, 0.005, false);
    for (let k = 0; k < 8; k++) posts.tri(b, b + 1 + ((k + 1) % 8), b + 1 + k);
  }

  for (const c of world.crosswalks || []) {
    // stripes run along the road, spaced across it
    const n = Math.max(2, Math.floor((c.width - 0.6) / 1.0));
    const nx = -c.dy, ny = c.dx;
    for (let i = 0; i < n; i++) {
      const o = -((n - 1) * 1.0) / 2 + i * 1.0;
      const x = c.x + nx * o, y = c.y + ny * o;
      const s = zebra.reserve(4);
      const len = 1.6, w = 0.25;
      for (const [a, b] of [[-len, -w], [len, -w], [len, w], [-len, w]]) zebra.v(x + c.dx * a + nx * b, y + c.dy * a + ny * b, c.z, (a + len) / (2 * len), (b + w) / (2 * w));
      zebra.tri(s, s + 1, s + 2);
      zebra.tri(s, s + 2, s + 3);
    }
  }

  // two-sided ribbons, so walls and fences look right from either side
  const both = (set, pts, cols, v) => { ribbon(set, pts, cols, v, 0); ribbon(set, pts, cols.slice().reverse(), v, 0); };
  for (const f of world.fences || []) {
    if (f.kind === 'hedge') {
      both(hedge, f.pts, [{ o: -0.4, dz: -0.05, u: 0 }, { o: -0.4, dz: 1.3, u: 0.4 }, { o: 0.4, dz: 1.3, u: 0.6 }, { o: 0.4, dz: -0.05, u: 1 }], 2);
    } else if (f.kind === 'wall') {
      both(wall, f.pts, [{ o: -0.15, dz: -0.2, u: 0 }, { o: -0.15, dz: 1.6, u: 0.45 }, { o: 0.15, dz: 1.6, u: 0.55 }, { o: 0.15, dz: -0.2, u: 1 }], 3);
    } else {
      both(fence, f.pts, [{ o: 0, dz: -0.1, u: 0 }, { o: 0, dz: 1.7, u: 1 }], 2.4);
      let acc = 0;
      for (let k = 1; k < f.pts.length; k++) {
        acc += Math.hypot(f.pts[k][0] - f.pts[k - 1][0], f.pts[k][1] - f.pts[k - 1][1]);
        if (acc < 2.4 && k < f.pts.length - 1) continue;
        acc = 0;
        box(fence, f.pts[k][0], f.pts[k][1], f.pts[k][2] - 0.3, 0.06, 0.06, 2.05);
      }
    }
  }
  return [poles, heads, posts, signs, zebra, fence, wall, hedge].flatMap((m) => m.finish());
}

export function sceneMeshes(world) {
  return [
    ...roadMeshes(world),
    ...railMeshes(world),
    ...waterMeshes(world),
    ...buildingMeshes(world),
    ...treeMeshes(world),
    ...guardrailMeshes(world),
    ...lampMeshes(world),
    ...powerMeshes(world),
    ...streetMeshes(world),
  ];
}

export { L };
