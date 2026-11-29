import JSZip from 'jszip';
import { encodePNG } from './png.js';
import { writeOBJ } from './obj.js';
import { LAYERS } from '../build/world.js';
import { terrainMeshes, sceneMeshes } from '../build/meshes.js';
import { texturePNG, canvasToJPG, canvasToPNG } from '../build/textures.js';
import { renderOverview } from '../build/minimap.js';

export async function exportGeneric(world, { id, title, frame, overview, terrainSpacing, onStep = () => {} }) {
  const zip = new JSZip();
  const { Nx, Ny } = world.grid;
  const D = id;

  onStep('Writing heightmap');
  const maxH = world.maxHeight;
  const hm = new Uint16Array(Nx * Ny);
  const lm = new Uint8Array(Nx * Ny * 3);
  const idx = new Uint8Array(Nx * Ny);
  for (let j = 0; j < Ny; j++) {
    for (let i = 0; i < Nx; i++) {
      const src = j * Nx + i, dst = (Ny - 1 - j) * Nx + i;
      hm[dst] = Math.round((world.heights[src] / maxH) * 65535);
      const c = LAYERS[world.layers[src]].color;
      lm.set(c, dst * 3);
      idx[dst] = world.layers[src];
    }
  }
  zip.file(`${D}/heightmap_16bit.png`, await encodePNG(Nx, Ny, hm, 1));
  zip.file(`${D}/landcover_color.png`, await encodePNG(Nx, Ny, lm, 3));
  zip.file(`${D}/landcover_index.png`, await encodePNG(Nx, Ny, idx, 1));
  const raw = new Uint8Array(Nx * Ny * 2);
  for (let k = 0; k < Nx * Ny; k++) { raw[2 * k] = hm[k] & 0xff; raw[2 * k + 1] = hm[k] >> 8; }
  zip.file(`${D}/heightmap_16bit_LE.raw`, raw);
  if (overview) zip.file(`${D}/satellite.jpg`, await canvasToJPG(overview, 0.9));
  zip.file(`${D}/overview.png`, await canvasToPNG(renderOverview(world, 1024, {})));

  onStep('Writing OBJ scene');
  const meshes = [
    ...terrainMeshes(world, terrainSpacing, { mode: 'layers', chunkCells: 256 }),
    ...sceneMeshes(world),
  ];
  const mats = [...new Set(meshes.map((m) => m.material))];
  const tex = Object.fromEntries(mats.map((m) => [m, `textures/${m}.png`]));
  for (const m of mats) zip.file(`${D}/textures/${m}.png`, await texturePNG(m));
  const { obj, mtl } = writeOBJ(meshes, tex, 'scene.mtl');
  zip.file(`${D}/scene.obj`, obj);
  zip.file(`${D}/scene.mtl`, mtl);

  onStep('Writing metadata');
  const meta = {
    title,
    frame,
    sizeMeters: [world.width, world.height],
    resolution: [Nx, Ny],
    metersPerPixel: world.cell,
    heightmap: { file: 'heightmap_16bit.png', minElevation: world.baseElevation, maxHeight: maxH, formula: 'elevation = baseElevation + value/65535*maxHeight' },
    layers: LAYERS.map((l, i) => ({ index: i, name: l.key, color: l.color })),
    roads: world.roads.map((r) => ({ name: r.name, kind: r.kind, width: r.width, lanes: r.lanes, oneway: r.oneway, surface: r.surface, bridge: !!r.bridge, points: r.pts.map((p) => p.map((v) => +v.toFixed(2))) })),
    buildings: world.buildings.map((b) => ({ base: +b.base.toFixed(2), top: +b.top.toFixed(2), ring: b.ring.map((p) => p.map((v) => +v.toFixed(2))) })),
    spawn: world.spawn.pos,
    route: world.route ? world.route.pts.map((p) => p.map((v) => +v.toFixed(2))) : null,
    guardrails: world.guardrails.map((g) => g.pts.map((p) => p.map((v) => +v.toFixed(2)))),
    streetLights: world.lamps.map((l) => l.slice(0, 3).map((v) => +v.toFixed(2))),
    powerLines: world.powerLines.map((p) => ({ kind: p.kind, poles: p.poles.map((q) => q.map((v) => +v.toFixed(2))) })),
  };
  zip.file(`${D}/world.json`, JSON.stringify(meta));
  zip.file(`${D}/README.txt`, `${title} - MapAnywhere generic export

heightmap_16bit.png     ${Nx}x${Ny}, ${world.cell.toFixed(2)} m/px, top = local +y (see world.json "frame"). Elevation = ${world.baseElevation.toFixed(1)} m + value/65535 * ${maxH.toFixed(1)} m
heightmap_16bit_LE.raw  Same data as RAW (Unity terrain import: 16-bit, Windows byte order, flip vertically OFF)
landcover_*.png         Surface mask (see world.json "layers")
scene.obj / .mtl        Everything as meshes. Y-up, 1 unit = 1 m, centred on the map centre.
world.json              Roads, buildings, route, guardrails, lights, power lines. Local meters (z up).
                        "frame" gives the centre lat/lon and rotation (radians, CCW from east).

Data: (c) OpenStreetMap contributors and Overture Maps Foundation (ODbL). Elevation: Terrain Tiles on AWS.
`);
  onStep('Compressing zip');
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}
