// fast_lane.ai v7: header (version, count, lapTime, sampleCount), points (xyz, length, id),
// extra count, 18 floats per point, then 0 for "no grid" so AC builds it on load.
import { BinWriter } from './binary.js';
import { routeAt } from '../build/world.js';

export function buildAiLine(route, { lane = 1.7, halfWidth = 3.6, step = 1.5, maxSpeed = 38 } = {}) {
  const n = Math.max(2, Math.floor(route.length / step));
  const pts = [];
  for (let k = 0; k <= n; k++) pts.push(routeAt(route, (k / n) * route.length, lane));
  const ds = route.length / n;
  const R = pts.map((_, k) => {
    const a = pts[Math.max(0, k - 4)].pos, b = pts[k].pos, c = pts[Math.min(n, k + 4)].pos;
    const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]), ca = Math.hypot(a[0] - c[0], a[1] - c[1]);
    const cross = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
    return cross < 1e-6 ? 10000 : Math.min(10000, (ab * bc * ca) / (2 * cross));
  });
  const v = R.map((r) => Math.min(maxSpeed, Math.sqrt(7.5 * r)));
  for (let k = n - 1; k >= 0; k--) v[k] = Math.min(v[k], Math.sqrt(v[k + 1] ** 2 + 2 * 6 * ds));
  v[0] = Math.min(v[0], 5);
  for (let k = 1; k <= n; k++) v[k] = Math.min(v[k], Math.sqrt(v[k - 1] ** 2 + 2 * 3.5 * ds));
  return pts.map((p, k) => {
    const next = pts[Math.min(n, k + 1)].pos, prev = pts[Math.max(0, k - 1)].pos;
    const dz = (next[2] - prev[2]) / (2 * ds || 1);
    const accel = k < n ? v[k + 1] - v[k] : 0;
    return {
      pos: p.pos, dir: p.dir, s: k * ds, speed: v[k], radius: R[k], grade: dz,
      gas: accel > 0.01 ? 1 : 0.3, brake: accel < -0.05 ? Math.min(1, -accel * 2) : 0,
      sideLeft: halfWidth + lane, sideRight: Math.max(0.5, halfWidth - lane),
    };
  });
}

export function writeFastLane(line) {
  const w = new BinWriter(line.length * 100 + 64);
  w.i32(7);
  w.i32(line.length);
  w.i32(0);
  w.i32(0);
  line.forEach((p, i) => {
    w.f32(p.pos[0]); w.f32(p.pos[2] + 0.1); w.f32(p.pos[1]);
    w.f32(p.s);
    w.i32(i);
  });
  w.i32(line.length);
  for (let i = 0; i < line.length; i++) {
    const p = line[i];
    const seg = i + 1 < line.length ? line[i + 1].s - p.s : 0;
    const fl = Math.hypot(p.dir[0], p.grade, p.dir[1]) || 1;
    const vals = [
      p.speed, p.gas, p.brake, 0, p.radius, p.sideLeft, p.sideRight, 0, 0,
      0, 1, 0,
      seg,
      p.dir[0] / fl, p.grade / fl, p.dir[1] / fl,
      0, p.grade,
    ];
    for (const x of vals) w.f32(x);
  }
  w.i32(0);
  return w.result();
}
