import JSZip from 'jszip';
import { BinWriter } from './binary.js';
import { encodePNG } from './png.js';
import { writeDAE } from './dae.js';
import { LAYERS } from '../build/world.js';
import { roadMeshes, railMeshes, waterMeshes, buildingMeshes, treeMeshes, guardrailMeshes, lampMeshes, powerMeshes, streetMeshes } from '../build/meshes.js';
import { sampleField, nearestIndex } from '../build/raster.js';
import { texturePNG, canvasToJPG } from '../build/textures.js';
import { renderOverview } from '../build/minimap.js';

const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
}));

export function writeTer(heightsU16, layers, size, materialNames) {
  const w = new BinWriter(size * size * 3 + 1024);
  w.u8w(9);
  w.u32(size);
  for (let i = 0; i < heightsU16.length; i++) w.u16(heightsU16[i]);
  w.bytes(layers);
  w.u32(materialNames.length);
  for (const m of materialNames) w.str8(m);
  return w.result();
}

export function quantizeHeights(h, maxHeight) {
  const out = new Uint16Array(h.length);
  const s = 65535 / maxHeight;
  for (let i = 0; i < h.length; i++) out[i] = Math.max(0, Math.min(65535, Math.round(h[i] * s)));
  return out;
}

const GROUND = { road_asphalt: 'ASPHALT', road_dirt: 'DIRT', road_marking: 'ASPHALT', rail_track: 'GRAVEL', sidewalk: 'ASPHALT', curb: 'ASPHALT' };

function rotationFacing([dx, dy]) {
  const s = dx, c = -dy;
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

export function squareTerrain(world, maxSize = 8192) {
  const { grid } = world;
  const side = Math.max(grid.width, grid.height);
  const n = Math.max(grid.Nx, grid.Ny);
  let S = 256;
  while (S < n && S < maxSize) S *= 2;
  // barely over a power of two: use the smaller size with slightly bigger cells
  if (S > 256 && n / (S / 2) < 1.2) S /= 2;
  const cell = Math.max(grid.cell, side / (S - 1));
  const x0 = (-(S - 1) * cell) / 2;
  const heights = new Float32Array(S * S);
  const layers = new Uint8Array(S * S);
  for (let j = 0; j < S; j++) {
    const y = x0 + j * cell;
    for (let i = 0; i < S; i++) {
      const x = x0 + i * cell;
      heights[j * S + i] = sampleField(world.heights, grid, x, y);
      const inside = Math.abs(x) <= grid.hx && Math.abs(y) <= grid.hy;
      layers[j * S + i] = inside ? world.layers[nearestIndex(grid, x, y)] : 0;
    }
  }
  return { S, cell, x0, heights, layers };
}

export async function exportBeamNG(world, { id, title, description, overview, onStep = () => {} }) {
  const zip = new JSZip();
  const L = `levels/${id}`;
  const A = `/levels/${id}`;
  const mp = (m) => `${id}_${m}`;

  onStep('Writing terrain');
  const ter = squareTerrain(world);
  const N = ter.S;
  const maxHeight = Math.ceil(world.maxHeight + 20);
  const hq = quantizeHeights(ter.heights, maxHeight);
  const terMats = LAYERS.map((l) => mp(l.key));
  zip.file(`${L}/theterrain.ter`, writeTer(hq, ter.layers, N, terMats));
  const flip = new Uint16Array(N * N);
  for (let j = 0; j < N; j++) flip.set(hq.subarray(j * N, (j + 1) * N), (N - 1 - j) * N);
  zip.file(`${L}/theterrain.terrainheightmap.png`, await encodePNG(N, N, flip, 1));
  zip.file(`${L}/theterrain.terrain.json`, JSON.stringify({
    binaryFormat: 'version(char), size(unsigned int), heightMap(heightMapSize * heightMapItemSize), layerMap(layerMapSize * layerMapItemSize), materialNames',
    datafile: `${A}/theterrain.ter`,
    heightMapItemSize: 2,
    heightMapSize: N * N,
    heightmapImage: `${A}/theterrain.terrainheightmap.png`,
    layerMapItemSize: 1,
    layerMapSize: N * N,
    materials: terMats,
    size: N,
    version: 9,
  }, null, 2));

  onStep('Writing terrain materials');
  const texSet = `${id}_TerrainMaterialTextureSet`;
  const terrainMaterials = {
    [texSet]: {
      name: texSet, class: 'TerrainMaterialTextureSet', persistentId: uuid(),
      baseTexSize: [512, 512], detailTexSize: [512, 512], macroTexSize: [512, 512],
    },
  };
  for (const l of LAYERS) {
    const file = `t_${l.key.toLowerCase()}.png`;
    zip.file(`${L}/art/terrains/${file}`, await texturePNG(`terrain_${l.key}`));
    const path = `${A}/art/terrains/${file}`;
    terrainMaterials[mp(l.key)] = {
      name: mp(l.key), internalName: mp(l.key), class: 'TerrainMaterial', persistentId: uuid(),
      groundmodelName: l.beam,
      baseColorBaseTex: path, baseColorBaseTexSize: 64,
      baseColorDetailTex: path, detailSize: 8, baseColorDetailStrength: [1, 1],
      roughnessBaseTex: '', roughnessDetailTex: '',
      diffuseMap: path, diffuseSize: 64, detailMap: path, detailDistance: 80,
    };
  }
  zip.file(`${L}/art/terrains/main.materials.json`, JSON.stringify(terrainMaterials, null, 2));

  const shapeDir = `${L}/art/shapes/mapanywhere`;
  const shapePath = `${A}/art/shapes/mapanywhere`;
  const roadSet = roadMeshes(world);
  const street = streetMeshes(world);
  const paint = (m) => m.material === 'road_marking';
  const groups = [
    { file: 'roads.dae', meshes: roadSet.filter((m) => !paint(m)), collision: true },
    { file: 'markings.dae', meshes: [...roadSet, ...street].filter(paint), collision: false },
    { file: 'streetdetails.dae', meshes: street.filter((m) => !paint(m)), collision: true },
    { file: 'buildings.dae', meshes: buildingMeshes(world), collision: true },
    { file: 'trees.dae', meshes: treeMeshes(world), collision: true },
    { file: 'guardrails.dae', meshes: guardrailMeshes(world), collision: true },
    { file: 'streetlights.dae', meshes: lampMeshes(world), collision: true },
    { file: 'powerlines.dae', meshes: powerMeshes(world), collision: true },
    { file: 'water.dae', meshes: waterMeshes(world), collision: false },
    { file: 'rails.dae', meshes: railMeshes(world), collision: false },
  ].filter((g) => g.meshes.length);

  const usedMats = new Set();
  const statics = [];
  for (const g of groups) {
    onStep(`Writing ${g.file}`);
    const meshes = g.meshes.map((m) => ({ ...m, material: mp(m.material) }));
    meshes.forEach((m) => usedMats.add(m.material));
    const tex = Object.fromEntries(meshes.map((m) => [m.material, `${m.material.slice(id.length + 1)}.png`]));
    zip.file(`${shapeDir}/${g.file}`, writeDAE(meshes, tex));
    statics.push({
      name: `ma_${g.file.replace('.dae', '')}`, class: 'TSStatic', persistentId: uuid(), __parent: 'MissionGroup',
      position: [0, 0, 0], shapeName: `${shapePath}/${g.file}`,
      collisionType: g.collision ? 'Visible Mesh' : 'None',
      decalType: g.collision ? 'Visible Mesh' : 'None',
    });
  }
  const shapeMaterials = {};
  for (const m of usedMats) {
    const base = m.slice(id.length + 1);
    zip.file(`${shapeDir}/${base}.png`, await texturePNG(base));
    const water = base === 'water';
    shapeMaterials[m] = {
      name: m, mapTo: m, class: 'Material', persistentId: uuid(), version: 1.5,
      Stages: [{
        baseColorMap: `${shapePath}/${base}.png`,
        roughnessFactor: water ? 0.05 : base.startsWith('road') ? 0.85 : base.startsWith('guardrail') ? 0.4 : 0.9,
        metallicFactor: base.startsWith('guardrail') || base === 'pole_steel' ? 0.8 : 0,
        ...(water ? { opacityFactor: 0.75 } : {}),
        ...(base === 'lamp_glow' ? { emissiveFactor: [1, 0.82, 0.55], glow: true } : {}),
      }, {}, {}, {}],
      translucent: water,
      ...(GROUND[base] ? { groundType: GROUND[base] } : {}),
    };
  }

  onStep('Building traffic network');
  const aiMat = mp('ai_road');
  zip.file(`${shapeDir}/ai_road.png`, await texturePNG('ai_road'));
  shapeMaterials[aiMat] = {
    name: aiMat, mapTo: aiMat, class: 'Material', persistentId: uuid(), version: 1.5,
    Stages: [{ baseColorMap: `${shapePath}/ai_road.png`, opacityFactor: 0 }, {}, {}, {}],
    translucent: true, translucentZWrite: false,
  };
  zip.file(`${shapeDir}/main.materials.json`, JSON.stringify(shapeMaterials, null, 2));
  const decalRoads = [];
  for (const r of world.roads) {
    if (r.trail || r.pts.length < 2) continue;
    const nodes = [];
    let last = null;
    r.pts.forEach((p, i) => {
      const end = i === r.pts.length - 1;
      if (last && !end && Math.hypot(p[0] - last[0], p[1] - last[1]) < 8) return;
      nodes.push([+p[0].toFixed(2), +p[1].toFixed(2), +(p[2] + 0.05).toFixed(2), +r.width.toFixed(1)]);
      last = p;
    });
    decalRoads.push({
      class: 'DecalRoad', persistentId: uuid(), __parent: 'ai_roads',
      material: aiMat, drivability: r.surface === 'dirt' ? 0.5 : 1, oneWay: !!r.oneway,
      improvedSpline: true, breakAngle: 3, renderPriority: 10, textureLength: 5, overObjects: false,
      startEndFade: [0, 0], position: nodes[0].slice(0, 3), nodes,
    });
  }

  onStep('Writing scene');
  const spawn = world.spawn;
  const objects = [
    { name: 'theLevelInfo', class: 'LevelInfo', persistentId: uuid(), __parent: 'MissionGroup',
      canvasClearColor: [0, 0, 0, 255], fogColor: [0.62, 0.7, 0.8, 1], fogDensity: 0.0003, fogDensityOffset: 120,
      gravity: -9.81, visibleDistance: Math.max(2500, Math.min(12000, Math.max(world.width, world.height) * 1.2)), nearClip: 0.1 },
    { name: 'tod', class: 'TimeOfDay', persistentId: uuid(), __parent: 'MissionGroup',
      axisTilt: 23.44, dayLength: 1800, dayScale: 1, nightScale: 1.5, play: false, time: 0.83, startTime: 0.83, azimuthOverride: 0 },
    { name: 'sunsky', class: 'ScatterSky', persistentId: uuid(), __parent: 'MissionGroup',
      position: [0, 0, 0], skyBrightness: 40, sunScale: [1, 0.96, 0.9, 1], ambientScale: [0.9, 0.9, 1, 1],
      shadowDistance: 1600, shadowSoftness: 0.2, texSize: 2048, flareScale: 1, brightness: 1 },
    { name: 'theTerrain', class: 'TerrainBlock', persistentId: uuid(), __parent: 'MissionGroup',
      position: [ter.x0, ter.x0, 0], terrainFile: `${A}/theterrain.ter`, squareSize: ter.cell,
      maxHeight, baseTexSize: 1024, lightMapSize: 1024, castShadows: true, materialTextureSet: texSet },
    { name: 'spawn_default', class: 'SpawnSphere', persistentId: uuid(), __parent: 'MissionGroup',
      position: [spawn.pos[0], spawn.pos[1], spawn.pos[2] + 0.4], rotationMatrix: rotationFacing(spawn.dir),
      dataBlock: 'SpawnSphereMarker', spawnClass: 'BeamNGVehicle', radius: 1, sphereWeight: 1, indoorWeight: 1, outdoorWeight: 1 },
    ...statics,
    { name: 'ai_roads', class: 'SimGroup', persistentId: uuid(), __parent: 'MissionGroup' },
  ];
  zip.file(`${L}/main/items.level.json`, JSON.stringify({ name: 'MissionGroup', class: 'SimGroup', persistentId: uuid(), enabled: '1' }) + '\n');
  zip.file(`${L}/main/MissionGroup/items.level.json`, objects.map((o) => JSON.stringify(o)).join('\n') + '\n');
  if (decalRoads.length) zip.file(`${L}/main/MissionGroup/ai_roads/items.level.json`, decalRoads.map((o) => JSON.stringify(o)).join('\n') + '\n');

  onStep('Rendering previews');
  const preview = renderOverview(world, 768, { satellite: overview });
  zip.file(`${L}/${id}_preview.jpg`, await canvasToJPG(preview));
  zip.file(`${L}/info.json`, JSON.stringify({
    title, description, authors: 'MapAnywhere (OpenStreetMap contributors, Overture Maps Foundation, Terrain Tiles)',
    size: [Math.round(ter.S * ter.cell), Math.round(ter.S * ter.cell)],
    previews: [`${id}_preview.jpg`],
    defaultSpawnPointName: 'spawn_default',
    spawnPoints: [{ translationId: 'Start', objectname: 'spawn_default', preview: `${id}_preview.jpg` }],
    supportsTraffic: decalRoads.length > 0, supportsTimeOfDay: true,
  }, null, 2));

  zip.file(`${L}/README_MapAnywhere.txt`, beamReadme(id, title));
  onStep('Compressing zip');
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

const beamReadme = (id, title) => `${title} - generated by MapAnywhere

INSTALL
  Put the whole zip (don't unzip it) into your BeamNG.drive mods folder:
    Windows: %LOCALAPPDATA%\\BeamNG\\BeamNG.drive\\current\\mods\\
  Then launch the game > Freeroam > "${title}".

WHAT'S INSIDE
  levels/${id}/theterrain.ter        Terrain heights + painted surfaces (asphalt, grass, dirt, sand, rock...)
  levels/${id}/art/shapes/mapanywhere Roads, markings, buildings, trees, guardrails, street lights,
                                     power lines and water as static meshes
  main/MissionGroup/ai_roads          Invisible road network used by AI and traffic (F11 to view)

TIPS
  - Traffic: open the Traffic app or press Ctrl+T in Freeroam to spawn AI traffic.
  - Press F11 for the World Editor. Every object is in the MissionGroup.
  - If terrain textures look wrong in your game version, open World Editor > Terrain Painter
    and repaint; the heightmap PNG next to the .ter can be re-imported via Terrain > Import.
  - Data: (c) OpenStreetMap contributors and Overture Maps Foundation (ODbL). Elevation: Terrain Tiles on AWS (Mapzen, USGS, SRTM, etc.).
`;
