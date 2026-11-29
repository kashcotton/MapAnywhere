import { rng } from './raster.js';
import { encodePNG } from '../export/png.js';

function canvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function tileNoise(size, seed, octaves = 5, base = 4) {
  const out = new Float32Array(size * size);
  const r = rng(seed);
  let amp = 1, total = 0;
  for (let o = 0; o < octaves; o++) {
    const g = base << o;
    const lattice = new Float32Array(g * g).map(() => r());
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * g, y0 = Math.floor(fy), ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * g, x0 = Math.floor(fx), tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = lattice[y0 * g + x0], b = lattice[y0 * g + ((x0 + 1) % g)];
        const c = lattice[((y0 + 1) % g) * g + x0], d = lattice[((y0 + 1) % g) * g + ((x0 + 1) % g)];
        out[y * size + x] += ((a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy) * amp;
      }
    }
    total += amp;
    amp *= 0.55;
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

function paintNoise(size, seed, col, vary, { octaves = 5, base = 4, speck = 0, speckCol = null, hueVary = 0 } = {}) {
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const n = tileNoise(size, seed, octaves, base);
  const n2 = hueVary ? tileNoise(size, seed + 7, 3, 2) : null;
  const r = rng(seed + 99);
  for (let i = 0; i < size * size; i++) {
    let v = (n[i] - 0.5) * 2 * vary;
    let [R, G, B] = col;
    if (n2) { const h = (n2[i] - 0.5) * hueVary; R += h * 0.6; G += h; B -= h * 0.4; }
    if (speck && r() < speck) {
      if (speckCol) { [R, G, B] = speckCol; v *= 0.3; } else v += (r() - 0.5) * vary * 3;
    }
    img.data[4 * i] = clamp(R + v);
    img.data[4 * i + 1] = clamp(G + v);
    img.data[4 * i + 2] = clamp(B + v);
    img.data[4 * i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}
function window_(ctx, glass, frame) {
  ctx.fillStyle = frame;
  ctx.fillRect(36, 34, 56, 58);
  ctx.fillStyle = glass;
  ctx.fillRect(40, 38, 48, 50);
  ctx.fillStyle = 'rgba(170,200,220,0.35)';
  ctx.fillRect(40, 38, 22, 24);
  ctx.fillStyle = frame;
  ctx.fillRect(62, 38, 4, 50);
  ctx.fillRect(40, 60, 48, 3);
}
function facade(col, glass, vary, { shutters = null, trim = null } = {}) {
  const c = canvas(128);
  const ctx = c.getContext('2d');
  ctx.drawImage(paintNoise(128, col[0] + col[1], col, vary), 0, 0);
  if (trim) { ctx.fillStyle = trim; ctx.fillRect(0, 122, 128, 6); }
  window_(ctx, glass, trim || '#efebe2');
  if (shutters) { ctx.fillStyle = shutters; ctx.fillRect(24, 34, 11, 58); ctx.fillRect(93, 34, 11, 58); }
  return c;
}
// One shop bay by the ground floor: plinth, glazing with a door, sign band.
function storefront(band, frame, glass) {
  const c = canvas(128);
  const ctx = c.getContext('2d');
  ctx.drawImage(paintNoise(128, 49, [196, 190, 178], 8), 0, 0);
  ctx.fillStyle = band;
  ctx.fillRect(0, 0, 128, 26); // sign band at the top
  ctx.fillStyle = 'rgba(255,255,255,0.12)';
  ctx.fillRect(0, 22, 128, 4);
  ctx.fillStyle = frame;
  ctx.fillRect(4, 30, 120, 88);
  ctx.fillStyle = glass;
  ctx.fillRect(8, 34, 70, 80);
  ctx.fillRect(86, 34, 34, 80);
  ctx.fillStyle = 'rgba(190,215,230,0.25)';
  ctx.fillRect(8, 34, 32, 40);
  ctx.fillStyle = '#c9b27a';
  ctx.fillRect(112, 74, 3, 10); // door handle
  ctx.fillStyle = '#6f6a62';
  ctx.fillRect(0, 118, 128, 10); // plinth at street level
  return c;
}
function roofTex(col, seed) {
  const c = paintNoise(256, seed, col, 16, { speck: 0.05 });
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  for (let y = 0; y < 256; y += 16) ctx.fillRect(0, y, 256, 3);
  ctx.fillStyle = 'rgba(0,0,0,0.12)';
  for (let y = 0; y < 256; y += 16) for (let x = (y / 16) % 2 ? 0 : 10; x < 256; x += 20) ctx.fillRect(x, y, 2, 16);
  return c;
}
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

const PAINTERS = {
  terrain_Grass: () => paintNoise(512, 11, [88, 122, 56], 26, { speck: 0.08, hueVary: 30 }),
  terrain_Asphalt: () => paintNoise(512, 12, [62, 62, 64], 14, { speck: 0.05, base: 8 }),
  terrain_Dirt: () => paintNoise(512, 13, [122, 98, 70], 22, { speck: 0.06, hueVary: 12 }),
  terrain_ForestFloor: () => paintNoise(512, 14, [70, 72, 42], 26, { speck: 0.12, speckCol: [96, 74, 44], hueVary: 24 }),
  terrain_Sand: () => paintNoise(512, 15, [204, 186, 146], 14, { speck: 0.04 }),
  terrain_Rock: () => paintNoise(512, 16, [118, 114, 106], 34, { octaves: 6, base: 3 }),
  terrain_Mud: () => paintNoise(512, 17, [78, 66, 50], 18, { hueVary: 10 }),
  terrain_Farmland: () => {
    const c = paintNoise(512, 18, [134, 122, 74], 20, { hueVary: 30 });
    const ctx = c.getContext('2d');
    ctx.globalAlpha = 0.18;
    ctx.fillStyle = '#3d3020';
    for (let x = 0; x < 512; x += 16) ctx.fillRect(x, 0, 5, 512);
    return c;
  },
  terrain_Concrete: () => {
    const c = paintNoise(512, 19, [152, 150, 144], 12, { speck: 0.04, base: 8 });
    const ctx = c.getContext('2d');
    ctx.strokeStyle = 'rgba(60,60,60,0.35)';
    ctx.lineWidth = 2;
    for (let k = 0; k <= 512; k += 128) { ctx.beginPath(); ctx.moveTo(k, 0); ctx.lineTo(k, 512); ctx.moveTo(0, k); ctx.lineTo(512, k); ctx.stroke(); }
    return c;
  },
  terrain_Gravel: () => paintNoise(512, 20, [138, 130, 116], 30, { speck: 0.3, base: 16, octaves: 3 }),
  road_asphalt: () => {
    const c = paintNoise(512, 21, [66, 66, 68], 12, { speck: 0.06, base: 8 });
    const ctx = c.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 512, 0);
    for (const [p, a] of [[0, 0], [0.22, 0.12], [0.3, 0], [0.7, 0], [0.78, 0.12], [1, 0]]) g.addColorStop(p, `rgba(20,20,22,${a})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 512);
    return c;
  },
  road_dirt: () => paintNoise(512, 22, [132, 108, 78], 24, { speck: 0.1, hueVary: 10 }),
  road_marking: () => paintNoise(64, 23, [236, 236, 230], 8),
  rail_track: () => {
    const c = paintNoise(256, 24, [112, 104, 94], 34, { speck: 0.4, base: 16, octaves: 3 });
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#4a3b2c';
    for (let k = 0; k < 4; k++) ctx.fillRect(35, k * 64 + 20, 186, 22);
    ctx.fillStyle = '#7c7f86';
    ctx.fillRect(73, 0, 6, 256);
    ctx.fillRect(177, 0, 6, 256);
    return c;
  },
  water: () => paintNoise(256, 25, [44, 82, 104], 14, { hueVary: 8 }),
  wall_plaster: () => facade([232, 226, 212], '#3a4550', 8, { shutters: '#6d7f6a' }),
  wall_plaster_warm: () => facade([222, 196, 160], '#3a4550', 8, { shutters: '#7a4a32' }),
  wall_siding: () => {
    const c = facade([206, 212, 214], '#33404b', 6, { trim: '#f2f2ee' });
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (let y = 0; y < 128; y += 8) ctx.fillRect(0, y, 128, 1.5);
    return c;
  },
  wall_brick: () => {
    const c = canvas(128);
    const ctx = c.getContext('2d');
    ctx.drawImage(paintNoise(128, 31, [150, 78, 58], 18), 0, 0);
    ctx.fillStyle = 'rgba(210,200,185,0.55)';
    for (let y = 0; y < 128; y += 8) {
      ctx.fillRect(0, y, 128, 1.5);
      for (let x = (y / 8) % 2 ? 0 : 8; x < 128; x += 16) ctx.fillRect(x, y, 1.5, 8);
    }
    window_(ctx, '#2c3540', '#e8e0d0');
    return c;
  },
  wall_office: () => {
    const c = canvas(128);
    const ctx = c.getContext('2d');
    ctx.drawImage(paintNoise(128, 32, [120, 132, 140], 8), 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, '#5d7286'); g.addColorStop(1, '#2d3a47');
    ctx.fillStyle = g;
    ctx.fillRect(6, 14, 116, 92);
    ctx.fillStyle = 'rgba(200,215,225,0.5)';
    ctx.fillRect(62, 14, 3, 92);
    return c;
  },
  wall_concrete: () => facade([176, 172, 164], '#2f3740', 10, { trim: '#9c978e' }),
  roof_tiles: () => roofTex([150, 70, 50], 33),
  roof_slate: () => roofTex([70, 74, 80], 34),
  roof_shingle: () => roofTex([98, 84, 72], 35),
  roof_flat: () => paintNoise(256, 27, [104, 102, 98], 16, { speck: 0.08 }),
  door: () => {
    const c = canvas(64);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#5a3b26'; ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 2;
    ctx.strokeRect(10, 8, 44, 22); ctx.strokeRect(10, 36, 44, 22);
    ctx.fillStyle = '#c9a54a'; ctx.fillRect(48, 32, 4, 4);
    return c;
  },
  guardrail: () => {
    const c = paintNoise(64, 36, [176, 180, 184], 10);
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(0, 20, 64, 8);
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(0, 40, 64, 6);
    return c;
  },
  guardrail_post: () => paintNoise(32, 37, [120, 124, 128], 10),
  lamp_pole: () => paintNoise(32, 38, [96, 100, 104], 8),
  lamp_glow: () => paintNoise(32, 39, [255, 226, 170], 6),
  pole_wood: () => paintNoise(64, 40, [92, 72, 52], 14),
  pole_steel: () => paintNoise(64, 41, [140, 144, 146], 12),
  wire: () => paintNoise(16, 42, [32, 32, 34], 4),
  ai_road: () => { const c = canvas(4); return c; },
  sidewalk: () => {
    const c = paintNoise(256, 43, [178, 174, 166], 10, { speck: 0.05, base: 8 });
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(70,70,70,0.45)';
    ctx.fillRect(0, 0, 256, 3); // slab joint every 1.5 m (one texture repeat)
    ctx.fillRect(0, 0, 3, 256);
    return c;
  },
  curb: () => paintNoise(64, 44, [190, 188, 182], 10),
  signal_pole: () => paintNoise(32, 45, [70, 74, 72], 6),
  sign_post: () => paintNoise(32, 46, [150, 152, 154], 6),
  signal_head: () => {
    const c = canvas(64);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#1d1f1d';
    ctx.fillRect(0, 0, 64, 64);
    [['#c8261e', 12], ['#d79a1b', 32], ['#2aa04a', 52]].forEach(([col, y]) => {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(32, y, 8, 0, Math.PI * 2); ctx.fill();
    });
    return c;
  },
  stop_sign: () => {
    const c = canvas(128);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#b81d1d';
    ctx.beginPath();
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
      ctx.lineTo(64 + Math.cos(a) * 58, 64 + Math.sin(a) * 58);
    }
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('STOP', 64, 66);
    return c;
  },
  fence_wood: () => {
    const c = paintNoise(128, 47, [128, 98, 68], 16);
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(40,28,18,0.45)';
    for (let x = 0; x < 128; x += 16) ctx.fillRect(x, 0, 2, 128);
    return c;
  },
  garden_wall: () => {
    const c = paintNoise(128, 48, [176, 168, 154], 12);
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgba(60,55,50,0.25)';
    for (let y = 0; y < 128; y += 21) ctx.fillRect(0, y, 128, 2);
    return c;
  },
  storefront_a: () => storefront('#7d2b2b', '#e9e2d0', '#2b3a44'),
  storefront_b: () => storefront('#22465e', '#d8dde2', '#2f3438'),
  storefront_c: () => storefront('#3c5a35', '#ece6d6', '#333a36'),
  tree_bark: () => paintNoise(64, 28, [84, 64, 46], 16),
  tree_leaves: () => paintNoise(128, 29, [64, 104, 44], 30, { hueVary: 20 }),
  tree_conifer: () => paintNoise(128, 30, [40, 72, 42], 22, { hueVary: 10 }),
};

export const TEXTURE_NAMES = Object.keys(PAINTERS);

const cache = new Map();
export function textureCanvas(name) {
  if (!cache.has(name)) cache.set(name, PAINTERS[name]());
  return cache.get(name);
}

export async function canvasToPNG(c) {
  const ctx = c.getContext('2d');
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  return encodePNG(c.width, c.height, new Uint8Array(d.buffer), 4);
}

export async function canvasToJPG(c, q = 0.88) {
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q));
  return new Uint8Array(await blob.arrayBuffer());
}

export async function texturePNG(name) {
  return canvasToPNG(textureCanvas(name));
}
