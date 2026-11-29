import { makeProjection, routeFrame, metersPerPixel } from './data/geo.js';
import { TileLayer, tilesForRegion, sampleElevationGrid, drawImagery } from './data/tiles.js';
import { fetchOSM, parseOSM, bboxFilter, corridorFilter } from './data/osm.js';
import { makeGrid } from './build/raster.js';
import { buildWorld } from './build/world.js';

const BYTES_PER_CELL = 30;

export function planArea({ center, width, height, cell }) {
  const proj = makeProjection(center.lat, center.lon, 0);
  const grid = makeGrid(width, height, cell);
  return { mode: 'area', proj, grid, route: null, corridor: 0, frame: { lat: center.lat, lon: center.lon, rotation: 0 } };
}

export function planRoute({ latlngs, corridor, cell }) {
  const { proj, hx, hy } = routeFrame(latlngs, corridor + 40);
  const grid = makeGrid(hx * 2, hy * 2, cell);
  const route = latlngs.map(([la, lo]) => proj.toLocal(la, lo));
  return { mode: 'route', proj, grid, route, latlngs, corridor, frame: { lat: proj.lat0, lon: proj.lon0, rotation: proj.rot } };
}

function usefulArea(plan) {
  if (plan.mode !== 'route') return plan.grid.width * plan.grid.height;
  let len = 0;
  for (let k = 1; k < plan.route.length; k++) len += Math.hypot(plan.route[k][0] - plan.route[k - 1][0], plan.route[k][1] - plan.route[k - 1][1]);
  return Math.min(plan.grid.width * plan.grid.height, len * plan.corridor * 2 + Math.PI * plan.corridor ** 2);
}

export function estimate(plan) {
  const cells = plan.grid.Nx * plan.grid.Ny;
  const area = usefulArea(plan);
  return {
    cells,
    ramGB: (cells * BYTES_PER_CELL) / 1e9,
    areaKm2: area / 1e6,
    minutes: Math.max(0.5, (area / 1e6) * 0.25 + cells / 4e7),
  };
}

function simplifyLatLngs(latlngs, minStep) {
  const out = [latlngs[0]];
  const proj = makeProjection(latlngs[0][0], latlngs[0][1]);
  let last = proj.toLocal(...latlngs[0]);
  for (let k = 1; k < latlngs.length - 1; k++) {
    const p = proj.toLocal(...latlngs[k]);
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minStep) { out.push(latlngs[k]); last = p; }
  }
  out.push(latlngs[latlngs.length - 1]);
  return out;
}

export async function generate({ plan, options, signal, onStep, onProgress }) {
  const { proj, grid, route, corridor } = plan;
  const lat = proj.lat0;
  const regionOpts = route ? { route, reach: corridor + 60 } : {};

  let demZ = 15;
  while (demZ > 9 && tilesForRegion(proj, grid.hx, grid.hy, demZ, regionOpts).length > 1600) demZ--;
  const demRes = metersPerPixel(lat, demZ);
  const dem = new TileLayer('terrarium', demZ);
  let fillZ = Math.min(demZ - 2, 12);
  while (fillZ > 5 && tilesForRegion(proj, grid.hx, grid.hy, fillZ).length > 80) fillZ--;
  const fill = new TileLayer('terrarium', fillZ);

  const progress = { dem: 0, osm: 0, sat: options.satellite ? 0 : 1 };
  let osmStatus = 'waiting';
  const report = () => {
    onProgress?.(0.5 * (progress.dem * 0.4 + progress.osm * 0.35 + progress.sat * 0.25));
    const parts = [`elevation ${Math.round(progress.dem * 100)}%`, `map data ${progress.osm ? 'done' : osmStatus}`];
    if (options.satellite) parts.push(`imagery ${Math.round(progress.sat * 100)}%`);
    onStep(`Downloading: ${parts.join(', ')}`);
  };
  report();

  const demP = (async () => {
    await fill.ensure(tilesForRegion(proj, grid.hx, grid.hy, fillZ), { signal });
    await dem.ensure(tilesForRegion(proj, grid.hx, grid.hy, demZ, regionOpts), { signal, onProgress: (p) => { progress.dem = p; report(); } });
  })();

  const filter = route
    ? corridorFilter(simplifyLatLngs(plan.latlngs, Math.max(30, corridor / 2)), corridor)
    : bboxFilter(proj.bboxOfRect(grid.hx, grid.hy, 20));
  const osmP = fetchOSM(filter, { signal, onStatus: (s) => { osmStatus = s; report(); } })
    .then((j) => { progress.osm = 1; report(); return j; });

  let imagery = null;
  const satP = (async () => {
    if (!options.satellite) return null;
    const long = Math.max(grid.width, grid.height);
    const ovPx = Math.min(4096, Math.max(1024, Math.round(long / 1.2)));
    let ovZ = 18;
    while (ovZ > 8 && metersPerPixel(lat, ovZ) < (long / ovPx) * 0.7) ovZ--;
    while (ovZ > 8 && tilesForRegion(proj, grid.hx, grid.hy, ovZ, regionOpts).length > 900) ovZ--;
    const ov = new TileLayer('satellite', ovZ);
    const tiles = tilesForRegion(proj, grid.hx, grid.hy, ovZ, regionOpts);
    await ov.ensure(tiles, { signal, onProgress: (p) => { progress.sat = p; report(); } });
    const canvas = document.createElement('canvas');
    canvas.width = grid.width >= grid.height ? ovPx : Math.round((ovPx * grid.width) / grid.height);
    canvas.height = grid.width >= grid.height ? Math.round((ovPx * grid.height) / grid.width) : ovPx;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#5b6650';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await drawImagery(ov, ctx, proj, -grid.hx, -grid.hy, grid.hx, grid.hy, canvas.width, canvas.height, { signal });
    let detZ = 18;
    while (detZ > ovZ && metersPerPixel(lat, detZ) < 0.55) detZ--;
    imagery = { layer: new TileLayer('satellite', detZ), proj };
    return canvas;
  })();

  const [, osmJson, overview] = await Promise.all([demP, osmP, satP]);
  onStep('Sampling elevation');
  await new Promise((r) => setTimeout(r, 0));
  let rawHeights = sampleElevationGrid([dem, fill], proj, grid);
  dem.tiles.clear();
  const osm = parseOSM(osmJson, proj);
  onStep(`Found ${osm.roads.length} roads and ${osm.buildings.length} buildings`);

  const steps = ['Tracing', 'Smoothing', 'Computing', 'Painting', 'Carving', 'Laying', 'Detecting', 'Raising', 'Planting', 'Placing', 'Choosing'];
  const world = await buildWorld({
    grid, rawHeights, demRes, osm,
    route, corridor,
    opts: options,
    onStep: (m) => {
      onStep(m);
      const i = steps.findIndex((s) => m.startsWith(s));
      onProgress?.(0.5 + 0.5 * ((i + 1) / steps.length));
    },
  });
  rawHeights = null;
  world.frame = plan.frame;
  return { world, proj, overview, imagery };
}
