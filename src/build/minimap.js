import { LAYERS } from './world.js';

export function renderOverview(world, px = 1024, { satellite = null } = {}) {
  const { grid, heights: h, layers, cell } = world;
  const { Nx, Ny } = grid;
  const W = grid.width >= grid.height ? px : Math.max(1, Math.round((px * grid.width) / grid.height));
  const H = grid.width >= grid.height ? Math.max(1, Math.round((px * grid.height) / grid.width)) : px;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  if (satellite) {
    ctx.drawImage(satellite, 0, 0, W, H);
  } else {
    const img = ctx.createImageData(W, H);
    const sx = Nx / W, sy = Ny / H;
    for (let y = 0; y < H; y++) {
      const j = Math.min(Ny - 2, Math.max(1, Math.floor((H - 1 - y) * sy)));
      for (let x = 0; x < W; x++) {
        const i = Math.min(Nx - 2, Math.max(1, Math.floor(x * sx)));
        const k = j * Nx + i;
        const dx = (h[k + 1] - h[k - 1]) / (2 * cell), dy = (h[k + Nx] - h[k - Nx]) / (2 * cell);
        const shade = Math.max(0.35, Math.min(1.25, 0.85 + (-dx * 0.7 + dy * 0.7) * 0.9));
        let col = LAYERS[layers[k]].color;
        if (world.mask && !world.mask[k]) col = col.map((v) => v * 0.55 + 60);
        const o = 4 * (y * W + x);
        img.data[o] = Math.min(255, col[0] * shade);
        img.data[o + 1] = Math.min(255, col[1] * shade);
        img.data[o + 2] = Math.min(255, col[2] * shade);
        img.data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const k = W / grid.width;
  const P = (x, y) => [(x + grid.hx) * k, (grid.hy - y) * k];
  ctx.fillStyle = 'rgba(52,100,140,0.85)';
  for (const w of world.water) {
    ctx.beginPath();
    for (const ring of w.rings) ring.forEach(([x, y], i) => { const [a, b] = P(x, y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
    ctx.fill('evenodd');
  }
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(52,100,140,0.85)';
  for (const r of world.rivers) { ctx.lineWidth = Math.max(1, r.width * k); line(ctx, r.pts, P); }
  ctx.fillStyle = satellite ? 'rgba(230,220,200,0.5)' : '#b9ad9c';
  for (const b of world.buildings) {
    ctx.beginPath();
    b.ring.forEach(([x, y], i) => { const [a, bb] = P(x, y); i ? ctx.lineTo(a, bb) : ctx.moveTo(a, bb); });
    ctx.fill();
  }
  const sorted = world.roads.slice().sort((a, b) => a.prio - b.prio);
  for (const pass of [0, 1]) {
    for (const r of sorted) {
      ctx.lineWidth = Math.max(pass ? 1 : 2, r.width * k + (pass ? 0 : 2));
      ctx.strokeStyle = pass ? (r.surface === 'dirt' ? '#b89c74' : r.prio >= 7 ? '#f3d27a' : '#f4f2ee') : 'rgba(30,30,30,0.55)';
      line(ctx, r.pts, P);
    }
  }
  if (world.route) {
    ctx.lineWidth = Math.max(2.5, 4 * k);
    ctx.strokeStyle = '#e5484d';
    line(ctx, world.route.pts, P);
  }
  return c;
}

function line(ctx, pts, P) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => { const [a, b] = P(x, y); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); });
  ctx.stroke();
}

export function renderRoadOutline(world, px = 1024, { flipY = true, color = '#ffffff', minPrio = 0, routeOnly = false } = {}) {
  const { grid } = world;
  const k = px / Math.max(grid.width, grid.height);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(grid.width * k));
  c.height = Math.max(1, Math.round(grid.height * k));
  const ctx = c.getContext('2d');
  const P = (x, y) => [(x + grid.hx) * k, flipY ? (y + grid.hy) * k : (grid.hy - y) * k];
  if (routeOnly && world.route) {
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(3, 8 * k);
    line(ctx, world.route.pts, P);
    return c;
  }
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  for (const r of world.roads) {
    if (r.prio < minPrio) continue;
    ctx.lineWidth = Math.max(2, r.width * k);
    line(ctx, r.pts, P);
  }
  return c;
}
