import 'leaflet/dist/leaflet.css';
import './ui/style.css';
import L from 'leaflet';
import 'maplibre-gl/dist/maplibre-gl.css';
import * as maplibregl from 'maplibre-gl';
import maplibreWorker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
maplibregl.setWorkerUrl(maplibreWorker);
window.maplibregl = maplibregl;
await import('@maplibre/maplibre-gl-leaflet');
import { makeProjection } from './data/geo.js';
import { routeWaypoints } from './data/routing.js';
import { planArea, planRoute, estimate, generate, memoryError } from './pipeline.js';
import { GUIDES } from './ui/guides.js';

// A new deploy replaces the hashed code files. If this page is older than the deploy,
// loading a lazy chunk fails; reload once to pick up the new version (settings are saved).
const STALE = /dynamically imported module|Importing a module script failed|error loading dynamically imported|Unable to preload/i;
function reloadForUpdate() {
  try { if (result) return false; } catch { /* not initialised yet */ } // never throw away a finished build
  const last = +sessionStorage.getItem('ma.reloaded') || 0;
  if (Date.now() - last < 60000) return false;
  sessionStorage.setItem('ma.reloaded', String(Date.now()));
  location.reload();
  return true;
}
window.addEventListener('vite:preloadError', (e) => { if (reloadForUpdate()) e.preventDefault(); });

function explain(err) {
  if (err?.userMessage) return err.userMessage;
  const mem = memoryError(err);
  if (mem) return mem.userMessage;
  if (STALE.test(err?.message || '')) {
    return reloadForUpdate() ? 'MapAnywhere was just updated. Reloading…' : 'MapAnywhere was updated. Reload the page and try again.';
  }
  if (!navigator.onLine) return 'You’re offline. Reconnect and try again.';
  return `Something went wrong: ${err?.message || err}. Try again, and if it keeps happening, report it on GitHub.`;
}

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('ma.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('ma.' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
};

const DEFAULT_OPTS = { buildings: true, houses: true, trees: true, guardrails: true, poles: true, lights: true, details: true, trails: false, satellite: false };
const US = /^en-(US|LR|MM)$/i.test(navigator.language || '');
const state = {
  mode: store.get('mode', 'area'),
  units: store.get('units', US ? 'imperial' : 'metric'),
  area: store.get('area', { lat: 35.4675, lon: -83.9285, w: 3000, h: 3000 }),
  waypoints: store.get('waypoints', []),
  corridor: store.get('corridor', 250),
  res: store.get('res', 2),
  opts: { ...DEFAULT_OPTS, ...store.get('opts', {}) },
  name: store.get('name', ''),
  base: store.get('base', 'streets'),
};
let routeGeom = null;
let result = null;
let busy = false;
let abort = null;
const save = () => {
  for (const k of ['mode', 'units', 'area', 'waypoints', 'corridor', 'res', 'opts', 'name', 'base']) store.set(k, state[k]);
};

const MI = 1609.344, FT = 0.3048;
const imperial = () => state.units === 'imperial';
const bigUnit = () => (imperial() ? 'mi' : 'km');
const toBig = (m) => m / (imperial() ? MI : 1000);
const fromBig = (v) => v * (imperial() ? MI : 1000);
const smallUnit = () => (imperial() ? 'ft' : 'm');
const toSmall = (m) => m / (imperial() ? FT : 1);
const fromSmall = (v) => v * (imperial() ? FT : 1);
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
function fmtLen(m) {
  if (imperial()) return m < 0.25 * MI ? `${Math.round(m / FT).toLocaleString()} ft` : `${round(m / MI, m < 10 * MI ? 2 : 1)} mi`;
  return m < 1000 ? `${Math.round(m)} m` : `${round(m / 1000, m < 10000 ? 2 : 1)} km`;
}
const fmtArea = (w, h) => `${round(toBig(w), 2)} × ${round(toBig(h), 2)} ${bigUnit()}`;

const dark = matchMedia('(prefers-color-scheme: dark)');
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([state.area.lat, state.area.lon], 13);
L.control.zoom({ position: 'topright' }).addTo(map);
const BASES = {
  streets: () => L.maplibreGL({
    style: `https://tiles.openfreemap.org/styles/${dark.matches ? 'dark' : 'positron'}`,
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
  }),
  satellite: () => L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Imagery © Esri' }),
  topo: () => L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, attribution: '© OpenTopoMap (CC-BY-SA) · © OpenStreetMap' }),
};
let baseLayer;
function setBase(name) {
  state.base = name;
  baseLayer?.remove();
  baseLayer = BASES[name]().addTo(map);
  $$('.basemaps button').forEach((b) => b.classList.toggle('on', b.dataset.base === name));
  save();
}
$$('.basemaps button').forEach((b) => b.addEventListener('click', () => setBase(b.dataset.base)));
dark.addEventListener('change', () => state.base === 'streets' && setBase('streets'));
setBase(state.base);

const areaLayer = L.layerGroup();
const rect = L.rectangle([[0, 0], [0, 0]], { color: '#e5484d', weight: 2, fillOpacity: 0.06, interactive: false }).addTo(areaLayer);
const handleIcon = L.divIcon({ className: '', html: '<div class="handle"></div>', iconSize: [12, 12], iconAnchor: [6, 6] });
const corners = [0, 1, 2, 3].map(() => L.marker([0, 0], { draggable: true, icon: handleIcon, zIndexOffset: 1000 }).addTo(areaLayer));
const mover = L.marker([0, 0], { draggable: true, zIndexOffset: 900, icon: L.divIcon({ className: '', html: '<div class="handle move"></div>', iconSize: null }) }).addTo(areaLayer);
const SIGNS = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

function areaCorner(i) {
  const p = makeProjection(state.area.lat, state.area.lon);
  const [sx, sy] = SIGNS[i];
  return p.toLatLon((sx * state.area.w) / 2, (sy * state.area.h) / 2);
}
function drawArea() {
  const p = makeProjection(state.area.lat, state.area.lon);
  const b = p.bboxOfRect(state.area.w / 2, state.area.h / 2);
  rect.setBounds([[b.s, b.w], [b.n, b.e]]);
  corners.forEach((m, i) => m.setLatLng(areaCorner(i)));
  mover.setLatLng([state.area.lat, state.area.lon]);
  const el = mover.getElement()?.querySelector('.handle');
  if (el) el.textContent = fmtArea(state.area.w, state.area.h);
}
corners.forEach((m, i) => {
  let fixed;
  m.on('dragstart', () => { fixed = areaCorner((i + 2) % 4); });
  m.on('drag', (e) => {
    const c = e.latlng;
    const lat = (c.lat + fixed[0]) / 2, lon = (c.lng + fixed[1]) / 2;
    const p = makeProjection(lat, lon);
    const [x, y] = p.toLocal(c.lat, c.lng);
    state.area = { lat, lon, w: Math.max(200, Math.abs(x) * 2), h: Math.max(200, Math.abs(y) * 2) };
    drawArea();
    syncSizeInputs();
    updateEstimate();
  });
  m.on('dragend', save);
});
mover.on('drag', (e) => { state.area.lat = e.latlng.lat; state.area.lon = e.latlng.lng; drawArea(); });
mover.on('dragend', () => { save(); updateEstimate(); });

const routeLayer = L.layerGroup();
const band = L.polyline([], { color: '#e5484d', opacity: 0.13, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(routeLayer);
const routeLine = L.polyline([], { color: '#e5484d', weight: 4, opacity: 0.95, interactive: false }).addTo(routeLayer);
let pins = [];

function bandWeight() {
  const lat = map.getCenter().lat;
  const mpp = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** map.getZoom();
  band.setStyle({ weight: Math.max(6, (state.corridor * 2) / mpp) });
}
map.on('zoomend', bandWeight);

function drawPins() {
  pins.forEach((p) => p.remove());
  const n = state.waypoints.length;
  pins = state.waypoints.map((wp, i) => {
    const end = i === 0 || i === n - 1;
    const label = i === 0 ? 'A' : i === n - 1 ? 'B' : '';
    const icon = L.divIcon({ className: '', html: `<div class="pin${end ? '' : ' via'}">${label}</div>`, iconSize: end ? [24, 24] : [16, 16], iconAnchor: end ? [12, 12] : [8, 8] });
    const m = L.marker(wp, { draggable: true, icon, zIndexOffset: 1000 }).addTo(routeLayer);
    m.on('dragend', (e) => { const ll = e.target.getLatLng(); state.waypoints[i] = [ll.lat, ll.lng]; changedRoute(); });
    m.on('click', (e) => L.DomEvent.stopPropagation(e));
    return m;
  });
  const list = $('#waypoints');
  list.innerHTML = '';
  state.waypoints.forEach((wp, i) => {
    const li = document.createElement('li');
    const tag = i === 0 ? 'A' : i === n - 1 ? 'B' : String(i);
    li.innerHTML = `<span class="tag">${tag}</span><span class="coord">${wp[0].toFixed(5)}, ${wp[1].toFixed(5)}</span><button class="x" title="Remove point">×</button>`;
    li.querySelector('.x').onclick = () => { state.waypoints.splice(i, 1); changedRoute(); };
    list.appendChild(li);
  });
  $('#route-hint').hidden = n >= 2;
}

let routeCtl, routeTimer;
function changedRoute() {
  save();
  drawPins();
  clearTimeout(routeTimer);
  routeTimer = setTimeout(doRoute, 250);
}
async function doRoute() {
  routeCtl?.abort();
  const status = $('#route-status');
  if (state.waypoints.length < 2) {
    routeGeom = null;
    routeLine.setLatLngs([]); band.setLatLngs([]);
    status.textContent = state.waypoints.length === 1 ? 'Now click the finish.' : '';
    status.className = 'route-status';
    updateEstimate();
    return;
  }
  routeCtl = new AbortController();
  status.textContent = 'Finding the road…';
  status.className = 'route-status';
  try {
    routeGeom = await routeWaypoints(state.waypoints, { signal: routeCtl.signal });
  } catch (e) {
    if (e.name === 'AbortError') return;
    throw e;
  }
  routeLine.setLatLngs(routeGeom.latlngs);
  band.setLatLngs(routeGeom.latlngs);
  bandWeight();
  if (routeGeom.snapped) {
    status.textContent = `${fmtLen(routeGeom.distance)} along real roads`;
  } else {
    status.innerHTML = 'Road routing is unavailable, so points are joined in straight lines. <button class="link" id="retry">Retry</button>';
    status.className = 'route-status warn';
    $('#retry').onclick = doRoute;
  }
  updateEstimate();
}
$('#r-undo').onclick = () => { state.waypoints.pop(); changedRoute(); };
$('#r-reverse').onclick = () => { state.waypoints.reverse(); changedRoute(); };
$('#r-clear').onclick = () => { state.waypoints = []; changedRoute(); };

map.on('click', (e) => {
  if (busy || !$('#result').hidden) return;
  if (state.mode === 'area') {
    state.area.lat = e.latlng.lat; state.area.lon = e.latlng.lng;
    drawArea(); save(); updateEstimate();
  } else {
    state.waypoints.push([e.latlng.lat, e.latlng.lng]);
    changedRoute();
  }
});

function setMode(mode) {
  state.mode = mode;
  $$('.modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $$('[data-show]').forEach((el) => (el.hidden = el.dataset.show !== mode));
  if (mode === 'area') { routeLayer.remove(); areaLayer.addTo(map); drawArea(); } else { areaLayer.remove(); routeLayer.addTo(map); drawPins(); doRoute(); }
  save();
  updateEstimate();
}
$$('.modes button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

const PRESETS = { metric: [1, 2, 4, 8, 16], imperial: [0.5, 1, 2, 5, 10] };
function syncSizeInputs() {
  $('#w').value = round(toBig(state.area.w), 2);
  $('#h').value = round(toBig(state.area.h), 2);
  $$('.u-len').forEach((e) => (e.textContent = bigUnit()));
  $$('#presets button').forEach((b) => b.classList.toggle('on', Math.abs(fromBig(+b.dataset.v) - state.area.w) < 1 && Math.abs(state.area.w - state.area.h) < 1));
}
function renderPresets() {
  $('#presets').innerHTML = PRESETS[state.units].map((v) => `<button data-v="${v}">${v} ${bigUnit()}</button>`).join('');
  $$('#presets button').forEach((b) => b.addEventListener('click', () => {
    state.area.w = state.area.h = fromBig(+b.dataset.v);
    drawArea(); syncSizeInputs(); save(); updateEstimate();
    map.fitBounds(rect.getBounds(), { padding: [60, 60] });
  }));
  syncSizeInputs();
}
for (const [id, key] of [['#w', 'w'], ['#h', 'h']]) {
  $(id).addEventListener('input', () => {
    const v = parseFloat($(id).value);
    if (!(v > 0)) return;
    state.area[key] = Math.max(200, fromBig(v));
    drawArea(); save(); updateEstimate();
    $$('#presets button').forEach((b) => b.classList.remove('on'));
  });
  $(id).addEventListener('change', () => { syncSizeInputs(); map.fitBounds(rect.getBounds(), { padding: [60, 60] }); });
}
$('#use-view').onclick = () => {
  const b = map.getBounds();
  const c = b.getCenter();
  const p = makeProjection(c.lat, c.lng);
  const [x1, y1] = p.toLocal(b.getNorth(), b.getEast());
  state.area = { lat: c.lat, lon: c.lng, w: Math.max(200, Math.abs(x1) * 2 * 0.9), h: Math.max(200, Math.abs(y1) * 2 * 0.9) };
  drawArea(); syncSizeInputs(); save(); updateEstimate();
};

function syncCorridor() {
  $('#corridor').value = Math.round(toSmall(state.corridor));
  $('#corridor-unit').textContent = smallUnit();
}
$('#corridor').addEventListener('input', () => {
  const v = parseFloat($('#corridor').value);
  if (!(v > 0)) return;
  state.corridor = Math.max(30, Math.min(3000, fromSmall(v)));
  bandWeight(); save(); updateEstimate();
});

const RES = [{ m: 1, label: 'Fine' }, { m: 2, label: 'Standard' }, { m: 4, label: 'Coarse' }, { m: 8, label: 'Draft' }];
function renderRes() {
  $('#res').innerHTML = RES.map((r) => `<button data-m="${r.m}">${r.label}<small>${imperial() ? `${Math.round(r.m / FT)} ft` : `${r.m} m`}</small></button>`).join('');
  $$('#res button').forEach((b) => {
    b.classList.toggle('on', +b.dataset.m === state.res);
    b.addEventListener('click', () => { state.res = +b.dataset.m; renderRes(); save(); updateEstimate(); });
  });
}

$$('[data-opt]').forEach((cb) => {
  cb.addEventListener('change', () => {
    state.opts[cb.dataset.opt] = cb.checked;
    if (cb.dataset.opt === 'buildings') $('[data-opt="houses"]').disabled = !cb.checked;
    save();
  });
});
$('#name').addEventListener('input', () => { state.name = $('#name').value; save(); });

function setUnits(u) {
  state.units = u;
  $$('.units button').forEach((b) => b.classList.toggle('on', b.dataset.units === u));
  renderPresets(); syncCorridor(); renderRes(); drawArea(); save(); updateEstimate();
  if (routeGeom?.snapped) $('#route-status').textContent = `${fmtLen(routeGeom.distance)} along real roads`;
  if (result) renderResult();
}
$$('.units button').forEach((b) => b.addEventListener('click', () => setUnits(b.dataset.units)));

function currentPlan() {
  if (state.mode === 'area') return planArea({ center: { lat: state.area.lat, lon: state.area.lon }, width: state.area.w, height: state.area.h, cell: state.res });
  if (!routeGeom || routeGeom.latlngs.length < 2) return null;
  return planRoute({ latlngs: routeGeom.latlngs, corridor: state.corridor, cell: state.res });
}
const RAM_WARN = 1.5, RAM_MAX = 3.5;
function updateEstimate() {
  const el = $('#estimate');
  const btn = $('#build');
  const plan = currentPlan();
  if (!plan) {
    el.textContent = 'Set a start and finish to see the build size.';
    el.className = 'estimate';
    btn.disabled = true;
    return;
  }
  const e = estimate(plan);
  const ram = e.ramGB < 1 ? `${Math.round(e.ramGB * 1000)} MB` : `${round(e.ramGB, 1)} GB`;
  const mins = e.minutes < 1.5 ? 'about a minute' : `about ${Math.round(e.minutes)} min`;
  el.textContent = `${plan.grid.Nx.toLocaleString()} × ${plan.grid.Ny.toLocaleString()} grid · ${ram} memory · ${mins}`;
  el.className = 'estimate' + (e.ramGB > RAM_MAX ? ' bad' : e.ramGB > RAM_WARN ? ' warn' : '');
  if (e.ramGB > RAM_MAX) el.textContent += '. Too big for a browser tab, so pick a coarser detail.';
  else if (e.ramGB > RAM_WARN) el.textContent += '. Close other tabs first.';
  btn.disabled = busy || e.ramGB > RAM_MAX;
}

let searchCtl;
$('#search').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  const ul = $('#results');
  if (!q) return;
  const ll = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (ll) { goTo(+ll[1], +ll[2], null); ul.innerHTML = ''; return; }
  searchCtl?.abort();
  searchCtl = new AbortController();
  ul.innerHTML = '<li>Searching…</li>';
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=6&q=${encodeURIComponent(q)}`, { signal: searchCtl.signal });
    const list = await res.json();
    ul.innerHTML = list.length ? '' : '<li>No results</li>';
    for (const r of list) {
      const li = document.createElement('li');
      const [head, ...rest] = r.display_name.split(', ');
      li.innerHTML = '<b></b> <span></span>';
      li.querySelector('b').textContent = head;
      li.querySelector('span').textContent = rest.slice(0, 3).join(', ');
      li.onclick = () => { goTo(+r.lat, +r.lon, head); ul.innerHTML = ''; };
      ul.appendChild(li);
    }
  } catch (err) {
    if (err.name !== 'AbortError') ul.innerHTML = '<li>Search failed. Check your connection.</li>';
  }
});
function goTo(lat, lon, name) {
  if (state.mode === 'area') {
    state.area.lat = lat; state.area.lon = lon;
    drawArea(); map.fitBounds(rect.getBounds(), { padding: [60, 60] });
    updateEstimate();
  } else {
    map.setView([lat, lon], 14);
  }
  if (name && !state.name) { state.name = name.slice(0, 48); $('#name').value = state.name; }
  save();
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast' + (err ? ' err' : '');
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), err ? 9000 : 4500);
}
const setProgress = (p) => { $('#progress .bar i').style.width = `${Math.round(p * 100)}%`; };
const setStatus = (s) => { $('#status').textContent = s; };

function mapTitle() {
  if (state.name.trim()) return state.name.trim();
  const c = state.mode === 'area' ? [state.area.lat, state.area.lon] : state.waypoints[0] || [0, 0];
  return `Map ${c[0].toFixed(3)}, ${c[1].toFixed(3)}`;
}
function mapId() {
  const slug = mapTitle().toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 32);
  return 'ma_' + (slug || 'map');
}

$('#cancel').onclick = () => abort?.abort();
$('#build').addEventListener('click', async () => {
  const plan = currentPlan();
  if (busy || !plan) return;
  busy = true;
  abort = new AbortController();
  const signal = abort.signal;
  $('#build').hidden = true;
  $('#progress').hidden = false;
  setProgress(0.02);
  const t0 = performance.now();
  const est = estimate(plan);
  try {
    const out = await generate({
      plan,
      options: { ...state.opts, maxTrees: Math.round(Math.min(60000, 6000 * Math.sqrt(Math.max(1, est.areaKm2)))) },
      signal,
      onStep: (s) => { if (signal.aborted) throw new DOMException('Aborted', 'AbortError'); setStatus(s); },
      onProgress: setProgress,
    });
    result = { ...out, plan, title: mapTitle(), id: mapId(), seconds: (performance.now() - t0) / 1000, est };
    saveToMyMaps();
    renderResult();
    showResult(true);
    openPreview().catch((err) => { console.error(err); closePreview(); toast(`Couldn’t open the 3D preview. ${explain(err)}`, true); });
  } catch (err) {
    if (err?.name === 'AbortError' || signal.aborted) toast('Build cancelled.');
    else {
      console.error(err, err?.cause);
      toast(explain(err), true);
    }
  } finally {
    busy = false;
    abort = null;
    $('#progress').hidden = true;
    $('#build').hidden = false;
    updateEstimate();
  }
});

function renderResult() {
  if (!result) return;
  const { world } = result;
  const s = world.stats;
  $('#result-name').textContent = result.title;
  $('#result-sub').textContent = `${world.route ? `Road · ${fmtLen(world.route.length)}` : `Area · ${fmtArea(world.width, world.height)}`} · built in ${Math.round(result.seconds)} s${world.source ? ` · data: ${world.source.replace(/ \d{4}-\d{2}-\d{2}\.\d+$/, '')}` : ''}`;
  const items = [
    ['Roads', fmtLen(s.roadKm * 1000)],
    ['Buildings', s.buildings.toLocaleString()],
    ['Trees', s.trees.toLocaleString()],
    ['Traffic lights', (s.signals || 0).toLocaleString()],
    ['Crosswalks', (s.crosswalks || 0).toLocaleString()],
    ['Stop signs', (s.stopSigns || 0).toLocaleString()],
    ['Guardrails', fmtLen(s.guardrailKm * 1000)],
    ['Street lights', s.lamps.toLocaleString()],
    ['Relief', imperial() ? `${Math.round(s.relief / FT).toLocaleString()} ft` : `${Math.round(s.relief)} m`],
  ];
  $('#stats').innerHTML = items.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('#ai-wrap').hidden = !world.route;
}
function showResult(on) {
  $('#editor').hidden = on;
  $('#result').hidden = !on;
  $('#foot').hidden = on;
  if (!on) closePreview();
}
$('#back').onclick = () => showResult(false);

let preview, previewShown = null;
async function openPreview() {
  if (!result) return;
  $('#preview').hidden = false;
  $('#preview-title').textContent = result.title;
  if (!preview) {
    const { Preview } = await lazy.preview();
    preview = new Preview($('#preview'));
  }
  preview.visible = true;
  if (previewShown !== result) { preview.show(result.world, result.overview); previewShown = result; }
}
function closePreview() { $('#preview').hidden = true; if (preview) preview.visible = false; }
$('#view-3d').onclick = () => openPreview().catch((err) => { closePreview(); toast(`Couldn’t open the 3D preview. ${explain(err)}`, true); });
$('#close-3d').onclick = closePreview;

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$$('[data-export]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    if (!result || busy) return;
    busy = true;
    const label = btn.textContent;
    $$('[data-export]').forEach((b) => (b.disabled = true));
    const { world, overview, imagery, id, title, est } = result;
    const description = `${title}: a real-world ${world.route ? `road (${fmtLen(world.route.length)})` : `area (${fmtArea(world.width, world.height)})`} made with MapAnywhere from OpenStreetMap and open elevation data.`;
    const onStep = (s) => { btn.textContent = s.length > 22 ? s.slice(0, 21) + '…' : s; };
    const spacingFor = (verts) => Math.max(world.cell, Math.ceil(Math.sqrt(est.areaKm2 * 1e6) / verts / world.cell) * world.cell);
    try {
      let blob, file;
      if (btn.dataset.export === 'beamng') {
        const { exportBeamNG } = await lazy.beamng();
        blob = await exportBeamNG(world, { id, title, description, overview, onStep });
        file = `${id}_beamng.zip`;
      } else if (btn.dataset.export === 'assetto') {
        const { exportAssetto } = await lazy.assetto();
        blob = await exportAssetto(world, {
          id, title, description, overview,
          imagery: state.opts.satellite ? imagery : null,
          terrainSpacing: spacingFor(+$('#ac-detail').value),
          flipStart: $('#ac-flip').checked,
          aiLine: !!world.route && $('#ac-ai').checked,
          onStep,
        });
        file = `${id}_assettocorsa.zip`;
      } else {
        const { exportGeneric } = await lazy.generic();
        blob = await exportGeneric(world, { id, title, frame: world.frame, overview, terrainSpacing: spacingFor(640), onStep });
        file = `${id}_generic.zip`;
      }
      download(blob, file);
      toast(`Saved ${file} (${(blob.size / 1e6).toFixed(1)} MB)`);
    } catch (err) {
      console.error(err, err?.cause);
      toast(`Download failed. ${explain(err)}`, true);
    } finally {
      btn.textContent = label;
      $$('[data-export]').forEach((b) => (b.disabled = false));
      busy = false;
    }
  });
});

async function saveToMyMaps() {
  let thumb = '';
  try {
    const { renderOverview } = await lazy.minimap();
    thumb = renderOverview(result.world, 160, { satellite: result.overview }).toDataURL('image/jpeg', 0.7);
  } catch { /* thumbnails are optional */ }
  const list = store.get('maps', []);
  const entry = {
    key: Date.now(),
    name: result.title,
    mode: state.mode,
    area: { ...state.area },
    waypoints: state.waypoints.slice(),
    corridor: state.corridor,
    res: state.res,
    opts: { ...state.opts },
    summary: result.world.route ? `Road · ${fmtLen(result.world.route.length)}` : `Area · ${fmtArea(result.world.width, result.world.height)}`,
    thumb,
  };
  store.set('maps', [entry, ...list.filter((m) => m.name !== entry.name)].slice(0, 30));
}
function renderMyMaps() {
  const list = store.get('maps', []);
  const ul = $('#maps-list');
  ul.innerHTML = list.length ? '' : '<li class="empty">Nothing yet. Maps you build show up here.</li>';
  for (const m of list) {
    const li = document.createElement('li');
    li.innerHTML = '<img alt="" /><div class="meta"><b></b><small></small></div><button class="btn small">Open</button><button class="link">Delete</button>';
    if (m.thumb) li.querySelector('img').src = m.thumb;
    li.querySelector('b').textContent = m.name;
    li.querySelector('small').textContent = `${m.summary} · ${new Date(m.key).toLocaleDateString()}`;
    li.querySelector('.btn').onclick = () => {
      Object.assign(state, { mode: m.mode, area: m.area, waypoints: m.waypoints, corridor: m.corridor, res: m.res, opts: { ...DEFAULT_OPTS, ...m.opts }, name: m.name });
      save();
      $('#maps-dialog').close();
      showResult(false);
      initControls();
      if (m.mode === 'area') map.fitBounds(rect.getBounds(), { padding: [60, 60] });
      else if (m.waypoints.length) map.fitBounds(L.latLngBounds(m.waypoints), { padding: [80, 80] });
    };
    li.querySelector('.link').onclick = () => { store.set('maps', store.get('maps', []).filter((x) => x.key !== m.key)); renderMyMaps(); };
    ul.appendChild(li);
  }
}
$('#open-maps').onclick = () => { renderMyMaps(); $('#maps-dialog').showModal(); };

function openGuide(id) {
  const g = GUIDES.find((x) => x.id === id) || GUIDES[0];
  $('#guide-title').textContent = g.title;
  $('#guide-body').innerHTML = g.html;
  $$('#guide-nav button').forEach((b) => b.classList.toggle('on', b.dataset.id === g.id));
}
(function renderGuideNav() {
  const nav = $('#guide-nav');
  let group = '';
  for (const g of GUIDES) {
    if (g.group !== group) { group = g.group; nav.insertAdjacentHTML('beforeend', `<div class="group">${group}</div>`); }
    const b = document.createElement('button');
    b.dataset.id = g.id;
    b.textContent = g.title;
    b.onclick = () => openGuide(g.id);
    nav.appendChild(b);
  }
})();
$('#open-guides').onclick = () => { openGuide(GUIDES[0].id); $('#guides-dialog').showModal(); };
$$('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
$$('dialog').forEach((d) => d.addEventListener('click', (e) => { if (e.target === d) d.close(); }));

function initControls() {
  $$('.units button').forEach((b) => b.classList.toggle('on', b.dataset.units === state.units));
  $$('[data-opt]').forEach((cb) => (cb.checked = !!state.opts[cb.dataset.opt]));
  $('[data-opt="houses"]').disabled = !state.opts.buildings;
  $('#name').value = state.name;
  renderPresets();
  syncCorridor();
  renderRes();
  setMode(state.mode);
}
initControls();

// Load the code needed after a build while the page is idle, so a deploy that lands
// mid-session can't remove it and break the preview or downloads.
const lazy = {
  preview: () => import('./ui/preview.js'),
  beamng: () => import('./export/beamng.js'),
  assetto: () => import('./export/assetto.js'),
  generic: () => import('./export/generic.js'),
  minimap: () => import('./build/minimap.js'),
};
const warm = () => Object.values(lazy).forEach((load) => load().catch(() => {}));
if ('requestIdleCallback' in window) requestIdleCallback(warm, { timeout: 4000 }); else setTimeout(warm, 2000);

if (state.mode === 'area') map.fitBounds(rect.getBounds(), { padding: [60, 60] });
else if (state.waypoints.length) map.fitBounds(L.latLngBounds(state.waypoints), { padding: [80, 80] });
