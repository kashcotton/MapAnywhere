import { lonToTileX, latToTileY, tileXToLon, tileYToLat } from './geo.js';
import { decodePNG } from '../export/png.js';

export const SOURCES = {
  terrarium: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
  satellite: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
};

const tkey = (x, y) => x * 1048576 + y;

function loadImage(url, signal, tries = 3) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const onAbort = () => { img.src = ''; reject(new DOMException('Aborted', 'AbortError')); };
    signal?.addEventListener('abort', onAbort, { once: true });
    img.onload = () => { signal?.removeEventListener('abort', onAbort); resolve(img); };
    img.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (tries > 1) setTimeout(() => loadImage(url, signal, tries - 1).then(resolve, reject), 500);
      else resolve(null);
    };
    img.src = url;
  });
}

async function loadTerrarium(url, signal, tries = 3) {
  for (let t = 0; t < tries; t++) {
    try {
      const res = await fetch(url, { signal });
      if (res.status === 404 || res.status === 403) return null;
      if (!res.ok) throw new Error(`tile ${res.status}`);
      const png = await decodePNG(new Uint8Array(await res.arrayBuffer()));
      if (!png) return null;
      const { data, channels } = png;
      const out = new Float32Array(65536);
      for (let i = 0, j = 0; i < 65536; i++, j += channels) out[i] = data[j] * 256 + data[j + 1] + data[j + 2] / 256 - 32768;
      return out;
    } catch (e) {
      if (signal?.aborted) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  return null;
}

export class TileLayer {
  constructor(source, z) {
    this.source = source;
    this.z = z;
    this.tiles = new Map();
  }
  has(x, y) { return this.tiles.has(tkey(x, y)); }
  get(x, y) { return this.tiles.get(tkey(x, y)); }

  async ensure(list, { signal, onProgress, concurrency = 8 } = {}) {
    const todo = list.filter(([x, y]) => !this.tiles.has(tkey(x, y)));
    let done = 0;
    const queue = todo.slice();
    const worker = async () => {
      while (queue.length) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const [x, y] = queue.shift();
        const url = SOURCES[this.source](this.z, x, y);
        this.tiles.set(tkey(x, y), this.source === 'terrarium' ? await loadTerrarium(url, signal) : await loadImage(url, signal));
        onProgress?.(++done / todo.length);
      }
    };
    if (!todo.length) onProgress?.(1);
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  }
}

function distToPolyline(px, py, pts) {
  let best = Infinity;
  for (let k = 1; k < pts.length; k++) {
    const [ax, ay] = pts[k - 1], [bx, by] = pts[k];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1e-9;
    let t = ((px - ax) * dx + (py - ay) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    best = Math.min(best, Math.hypot(ax + t * dx - px, ay + t * dy - py));
  }
  return best;
}

export function tilesForRegion(proj, hx, hy, z, { route = null, reach = 0 } = {}) {
  const b = proj.bboxOfRect(hx, hy, 30);
  const x0 = Math.floor(lonToTileX(b.w, z)), x1 = Math.floor(lonToTileX(b.e, z));
  const y0 = Math.floor(latToTileY(b.n, z)), y1 = Math.floor(latToTileY(b.s, z));
  const out = [];
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const [ax, ay] = proj.toLocal(tileYToLat(ty, z), tileXToLon(tx, z));
      const [bx, by] = proj.toLocal(tileYToLat(ty + 1, z), tileXToLon(tx + 1, z));
      const cx = (ax + bx) / 2, cy = (ay + by) / 2;
      const r = Math.hypot(bx - ax, by - ay) / 2;
      if (Math.abs(cx) > hx + r || Math.abs(cy) > hy + r) continue;
      if (route && distToPolyline(cx, cy, route) > reach + r) continue;
      out.push([tx, ty]);
    }
  }
  return out;
}

export function sampleElevationGrid(layers, proj, grid) {
  const { Nx, Ny } = grid;
  const L = 32;
  const lx = Math.ceil((Nx - 1) / L) + 1, ly = Math.ceil((Ny - 1) / L) + 1;
  const zf = layers[0].z;
  const FX = new Float64Array(lx * ly), FY = new Float64Array(lx * ly);
  for (let b = 0; b < ly; b++) {
    for (let a = 0; a < lx; a++) {
      const [x, y] = grid.toLocal(Math.min(Nx - 1, a * L), Math.min(Ny - 1, b * L));
      const [lat, lon] = proj.toLatLon(x, y);
      FX[b * lx + a] = lonToTileX(lon, zf) * 256 - 0.5;
      FY[b * lx + a] = latToTileY(lat, zf) * 256 - 0.5;
    }
  }
  const getters = layers.map((layer) => {
    let lk = -1, la = null;
    return (gx, gy) => {
      const k = tkey(gx >> 8, gy >> 8);
      if (k !== lk) { lk = k; la = layer.tiles.get(k) || null; }
      return la ? la[(gy & 255) * 256 + (gx & 255)] : NaN;
    };
  });
  const bil = (get, fx, fy) => {
    const ix = Math.floor(fx), iy = Math.floor(fy), tx = fx - ix, ty = fy - iy;
    const a = get(ix, iy), b = get(ix + 1, iy), c = get(ix, iy + 1), d = get(ix + 1, iy + 1);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  };
  const out = new Float32Array(Nx * Ny);
  let missing = 0;
  for (let j = 0; j < Ny; j++) {
    const b = Math.min(ly - 2, Math.floor(j / L)), tb = (j - b * L) / L;
    for (let i = 0; i < Nx; i++) {
      const a = Math.min(lx - 2, Math.floor(i / L)), ta = (i - a * L) / L;
      const k00 = b * lx + a;
      const fx = (FX[k00] * (1 - ta) + FX[k00 + 1] * ta) * (1 - tb) + (FX[k00 + lx] * (1 - ta) + FX[k00 + lx + 1] * ta) * tb;
      const fy = (FY[k00] * (1 - ta) + FY[k00 + 1] * ta) * (1 - tb) + (FY[k00 + lx] * (1 - ta) + FY[k00 + lx + 1] * ta) * tb;
      let v = NaN;
      for (let l = 0; l < layers.length && Number.isNaN(v); l++) {
        const s = 2 ** (zf - layers[l].z);
        v = bil(getters[l], (fx + 0.5) / s - 0.5, (fy + 0.5) / s - 0.5);
      }
      if (Number.isNaN(v)) missing++;
      out[j * Nx + i] = v;
    }
  }
  if (missing) {
    for (let k = 0; k < out.length; k++) if (Number.isNaN(out[k])) out[k] = 0;
  }
  return out;
}

export async function drawImagery(layer, ctx, proj, rx0, ry0, rx1, ry1, W, H, { signal } = {}) {
  const hx = (rx1 - rx0) / 2, hy = (ry1 - ry0) / 2;
  const cx = (rx0 + rx1) / 2, cy = (ry0 + ry1) / 2;
  const shifted = { ...proj, toLocal: (la, lo) => { const [x, y] = proj.toLocal(la, lo); return [x - cx, y - cy]; }, toLatLon: (x, y) => proj.toLatLon(x + cx, y + cy) };
  shifted.bboxOfRect = proj.bboxOfRect.bind(shifted);
  const list = tilesForRegion(shifted, hx, hy, layer.z);
  await layer.ensure(list, { signal });
  const z = layer.z;
  const toCanvas = (lat, lon) => {
    const [x, y] = proj.toLocal(lat, lon);
    return [((x - rx0) / (rx1 - rx0)) * W, ((ry1 - y) / (ry1 - ry0)) * H];
  };
  ctx.save();
  for (const [tx, ty] of list) {
    const img = layer.get(tx, ty);
    if (!img) continue;
    const tl = toCanvas(tileYToLat(ty, z), tileXToLon(tx, z));
    const tr = toCanvas(tileYToLat(ty, z), tileXToLon(tx + 1, z));
    const bl = toCanvas(tileYToLat(ty + 1, z), tileXToLon(tx, z));
    ctx.setTransform((tr[0] - tl[0]) / 256, (tr[1] - tl[1]) / 256, (bl[0] - tl[0]) / 256, (bl[1] - tl[1]) / 256, tl[0], tl[1]);
    ctx.drawImage(img, 0, 0, 256.8, 256.8);
  }
  ctx.restore();
}
