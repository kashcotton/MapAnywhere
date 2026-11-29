// KN5 v5 layout:
// header "sc6969", version
// textures: count, then { active, name, size, bytes }
// materials: count, then { name, shader, blendMode, alphaTested, depthMode, props[], samplers[] }
// nodes, depth first: class (1 = dummy, 2 = mesh), name, childCount, active, data, children
import { BinWriter } from './binary.js';

export const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function writeKN5({ textures, materials, root }) {
  const w = new BinWriter(1 << 22);
  w.bytes(new TextEncoder().encode('sc6969'));
  w.i32(5);
  w.i32(textures.length);
  for (const t of textures) {
    w.i32(1);
    w.str32(t.name);
    w.i32(t.data.length);
    w.bytes(t.data);
  }
  w.i32(materials.length);
  for (const m of materials) {
    w.str32(m.name);
    w.str32(m.shader || 'ksPerPixel');
    w.u8w(m.blendMode || 0);
    w.bool(!!m.alphaTested);
    w.i32(m.depthMode || 0);
    const props = Object.entries(m.props || {});
    w.i32(props.length);
    for (const [k, v] of props) {
      w.str32(k);
      w.f32(v);
      for (let i = 0; i < 9; i++) w.f32(0);
    }
    const samplers = Object.entries(m.samplers || {});
    w.i32(samplers.length);
    samplers.forEach(([s, tex], slot) => {
      w.str32(s);
      w.i32(slot);
      w.str32(tex);
    });
  }
  writeNode(w, root);
  return w.result();
}

function writeNode(w, n) {
  const children = n.children || [];
  if (n.type === 'mesh') {
    w.i32(2);
    w.str32(n.name);
    w.i32(0);
    w.bool(true);
    w.bool(n.castShadows ?? true);
    w.bool(n.visible ?? true);
    w.bool(n.transparent ?? false);
    const { positions: p, normals: nm, uvs, tangents: tg, indices } = n;
    const vc = p.length / 3;
    if (vc > 65535) throw new Error(`KN5 mesh ${n.name} has ${vc} vertices (max 65535)`);
    w.i32(vc);
    for (let i = 0; i < vc; i++) {
      w.f32(p[3 * i]); w.f32(p[3 * i + 1]); w.f32(p[3 * i + 2]);
      w.f32(nm[3 * i]); w.f32(nm[3 * i + 1]); w.f32(nm[3 * i + 2]);
      w.f32(uvs[2 * i]); w.f32(uvs[2 * i + 1]);
      w.f32(tg[3 * i]); w.f32(tg[3 * i + 1]); w.f32(tg[3 * i + 2]);
    }
    w.i32(indices.length);
    for (let i = 0; i < indices.length; i++) w.u16(indices[i]);
    w.i32(n.materialId);
    w.i32(n.layer || 0);
    w.f32(n.lodIn || 0);
    w.f32(n.lodOut || 0);
    const bs = boundingSphere(p);
    w.f32(bs[0]); w.f32(bs[1]); w.f32(bs[2]); w.f32(bs[3]);
    w.bool(n.renderable ?? true);
  } else {
    w.i32(1);
    w.str32(n.name);
    w.i32(children.length);
    w.bool(n.active ?? true);
    for (const v of n.matrix || IDENTITY) w.f32(v);
    for (const c of children) writeNode(w, c);
  }
}

function boundingSphere(p) {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    x0 = Math.min(x0, p[i]); x1 = Math.max(x1, p[i]);
    y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    z0 = Math.min(z0, p[i + 2]); z1 = Math.max(z1, p[i + 2]);
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2;
  let r = 0;
  for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i] - cx, p[i + 1] - cy, p[i + 2] - cz));
  return [cx, cy, cz, r];
}

export function toKN5Mesh(mesh, materialId, extra = {}) {
  const { positions: p, normals: n, uvs, indices } = mesh;
  const vc = p.length / 3;
  const P = new Float32Array(vc * 3), Nn = new Float32Array(vc * 3), T = new Float32Array(vc * 3);
  for (let i = 0; i < vc; i++) {
    P[3 * i] = p[3 * i]; P[3 * i + 1] = p[3 * i + 2]; P[3 * i + 2] = p[3 * i + 1];
    const nx = n[3 * i], ny = n[3 * i + 2], nz = n[3 * i + 1];
    Nn[3 * i] = nx; Nn[3 * i + 1] = ny; Nn[3 * i + 2] = nz;
    let tx = 1 - nx * nx, ty = -nx * ny, tz = -nx * nz;
    const l = Math.hypot(tx, ty, tz) || 1;
    T[3 * i] = tx / l; T[3 * i + 1] = ty / l; T[3 * i + 2] = tz / l;
  }
  const I = new Uint16Array(indices.length);
  for (let t = 0; t < indices.length; t += 3) {
    I[t] = indices[t]; I[t + 1] = indices[t + 2]; I[t + 2] = indices[t + 1];
  }
  // meshes use v = 0 at the bottom of an image; DirectX puts it at the top
  const UV = new Float32Array(uvs.length);
  for (let i = 0; i < uvs.length; i += 2) { UV[i] = uvs[i]; UV[i + 1] = 1 - uvs[i + 1]; }
  return { type: 'mesh', name: mesh.name, positions: P, normals: Nn, uvs: UV, tangents: T, indices: I, materialId, ...extra };
}

export function kn5Dummy(name, [x, y, z], [dx, dy] = [0, 1]) {
  // AC is Y-up: x east, y up, z north
  const fx = dx, fz = dy;
  return {
    type: 'dummy',
    name,
    matrix: [fz, 0, -fx, 0, 0, 1, 0, 0, fx, 0, fz, 0, x, z, y, 1],
    children: [],
  };
}
