export function makeGrid(width, height, cell) {
  const Nx = Math.max(16, Math.round(width / cell)), Ny = Math.max(16, Math.round(height / cell));
  const x0 = (-(Nx - 1) * cell) / 2, y0 = (-(Ny - 1) * cell) / 2;
  return {
    Nx, Ny, cell, x0, y0,
    width: (Nx - 1) * cell, height: (Ny - 1) * cell,
    hx: ((Nx - 1) * cell) / 2, hy: ((Ny - 1) * cell) / 2,
    toLocal: (i, j) => [x0 + i * cell, y0 + j * cell],
  };
}

export function sampleField(field, grid, x, y) {
  const { Nx, Ny } = grid;
  let fx = (x - grid.x0) / grid.cell, fy = (y - grid.y0) / grid.cell;
  fx = fx < 0 ? 0 : fx > Nx - 1.0001 ? Nx - 1.0001 : fx;
  fy = fy < 0 ? 0 : fy > Ny - 1.0001 ? Ny - 1.0001 : fy;
  const i = Math.floor(fx), j = Math.floor(fy);
  const tx = fx - i, ty = fy - j;
  const k = j * Nx + i;
  const a = field[k], b = field[k + 1], c = field[k + Nx], d = field[k + Nx + 1];
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

export function nearestIndex(grid, x, y) {
  const { Nx, Ny } = grid;
  const i = Math.max(0, Math.min(Nx - 1, Math.round((x - grid.x0) / grid.cell)));
  const j = Math.max(0, Math.min(Ny - 1, Math.round((y - grid.y0) / grid.cell)));
  return j * Nx + i;
}

export function inside(grid, x, y, margin = 0) {
  return Math.abs(x) <= grid.hx - margin && Math.abs(y) <= grid.hy - margin;
}

export function blur(src, Nx, Ny, r, passes = 3) {
  r = Math.max(1, Math.round(r));
  let a = Float32Array.from(src);
  const tmp = new Float32Array(Math.max(Nx, Ny));
  const line = new Float32Array(Math.max(Nx, Ny));
  const inv = 1 / (2 * r + 1);
  const run = (n) => {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += line[k < 0 ? 0 : k > n - 1 ? n - 1 : k];
    for (let i = 0; i < n; i++) {
      tmp[i] = sum * inv;
      const add = i + r + 1, sub = i - r;
      sum += line[add > n - 1 ? n - 1 : add] - line[sub < 0 ? 0 : sub];
    }
  };
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < Ny; j++) {
      const row = j * Nx;
      for (let i = 0; i < Nx; i++) line[i] = a[row + i];
      run(Nx);
      for (let i = 0; i < Nx; i++) a[row + i] = tmp[i];
    }
    for (let i = 0; i < Nx; i++) {
      for (let j = 0; j < Ny; j++) line[j] = a[j * Nx + i];
      run(Ny);
      for (let j = 0; j < Ny; j++) a[j * Nx + i] = tmp[j];
    }
  }
  return a;
}

export function fillPolygon(rings, grid, cb) {
  const { Nx, Ny, cell, x0, y0 } = grid;
  let minY = Infinity, maxY = -Infinity;
  const edges = [];
  for (const ring of rings) {
    for (let k = 0; k < ring.length - 1; k++) {
      const [ax, ay] = ring[k], [bx, by] = ring[k + 1];
      if (ay === by) continue;
      edges.push([(ax - x0) / cell, (ay - y0) / cell, (bx - x0) / cell, (by - y0) / cell]);
      minY = Math.min(minY, ay, by);
      maxY = Math.max(maxY, ay, by);
    }
  }
  const j0 = Math.max(0, Math.ceil((minY - y0) / cell));
  const j1 = Math.min(Ny - 1, Math.floor((maxY - y0) / cell));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    xs.length = 0;
    for (const [ax, ay, bx, by] of edges) {
      if ((ay <= j && by > j) || (by <= j && ay > j)) xs.push(ax + ((j - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const i0 = Math.max(0, Math.ceil(xs[k]));
      const i1 = Math.min(Nx - 1, Math.floor(xs[k + 1]));
      for (let i = i0; i <= i1; i++) cb(j * Nx + i);
    }
  }
}

export function visitSegment(grid, ax, ay, bx, by, reach, cb) {
  const { Nx, Ny, cell, x0, y0 } = grid;
  const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - x0) / cell));
  const i1 = Math.min(Nx - 1, Math.ceil((Math.max(ax, bx) + reach - x0) / cell));
  const j0 = Math.max(0, Math.floor((Math.min(ay, by) - reach - y0) / cell));
  const j1 = Math.min(Ny - 1, Math.ceil((Math.max(ay, by) + reach - y0) / cell));
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1e-9;
  for (let j = j0; j <= j1; j++) {
    const py = y0 + j * cell;
    for (let i = i0; i <= i1; i++) {
      const px = x0 + i * cell;
      let t = ((px - ax) * dx + (py - ay) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx - px, ey = ay + t * dy - py;
      const d = Math.sqrt(ex * ex + ey * ey);
      if (d <= reach) cb(j * Nx + i, d, t);
    }
  }
}

export function polygonArea(ring) {
  let a = 0;
  for (let k = 0; k < ring.length - 1; k++) a += ring[k][0] * ring[k + 1][1] - ring[k + 1][0] * ring[k][1];
  return a / 2;
}

export function densify(pts, step) {
  const out = [pts[0]];
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
    const d = Math.hypot(bx - ax, by - ay);
    const n = Math.ceil(d / step);
    for (let s = 1; s <= n; s++) out.push([ax + ((bx - ax) * s) / n, ay + ((by - ay) * s) / n]);
  }
  return out;
}

export function clipPolyline(pts, hx, hy = hx, keep = null) {
  const inside = (p) => Math.abs(p[0]) <= hx && Math.abs(p[1]) <= hy && (!keep || keep(p[0], p[1]));
  const pieces = [];
  let cur = [];
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k];
    if (inside(p)) {
      if (!cur.length && k > 0) cur.push(edgePoint(pts[k - 1], p, inside));
      cur.push(p);
    } else {
      if (cur.length) { cur.push(edgePoint(p, pts[k - 1], inside)); pieces.push(cur); cur = []; }
    }
  }
  if (cur.length) pieces.push(cur);
  return pieces.filter((p) => p.length >= 2);
}
function edgePoint(out, inn, inside) {
  let a = out, b = inn;
  for (let k = 0; k < 20; k++) {
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (inside(m)) b = m; else a = m;
  }
  return b;
}

export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
