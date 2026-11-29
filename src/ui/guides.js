export const GUIDES = [
  {
    group: 'BeamNG.drive',
    id: 'beam-install',
    title: 'Install a map in BeamNG.drive',
    html: `
<ol>
  <li>Download the <b>BeamNG.drive</b> zip from the results panel. Don't unzip it.</li>
  <li>Open your mods folder. In the game: <b>Main menu → Mods → Open mods folder</b>. Or go there directly:
    <br><code>%LOCALAPPDATA%\\BeamNG\\BeamNG.drive\\current\\mods\\</code></li>
  <li>Drop the zip in. Start (or restart) the game.</li>
  <li><b>Freeroam</b> → your map's name → <b>Spawn</b>.</li>
</ol>
<p>You'll spawn on the road nearest the middle of your area, or at the start of your route.</p>`,
  },
  {
    group: 'BeamNG.drive',
    id: 'beam-missing',
    title: "Map not showing up? 6 fixes",
    html: `
<ol>
  <li><b>Keep it zipped.</b> BeamNG reads mod zips directly. If you extracted it, the folder must sit at <code>mods/unpacked/&lt;name&gt;/levels/...</code>.</li>
  <li><b>Check the mod is enabled.</b> Main menu → Mods → find it → enable.</li>
  <li><b>Clear the cache.</b> Launcher → Support Tools → Clear cache, then restart.</li>
  <li><b>Duplicate names.</b> Two maps with the same name collide. Rebuild with a different map name.</li>
  <li><b>Black or missing ground textures.</b> The terrain material format changes between game versions. The shape is still right: open the World Editor (F11) → Terrain Painter to repaint, or re-import <code>theterrain.terrainheightmap.png</code>.</li>
  <li><b>Look at the log.</b> <code>%LOCALAPPDATA%\\BeamNG\\BeamNG.drive\\current\\beamng.log</code>. Search for your map's id (it starts with <code>ma_</code>).</li>
</ol>`,
  },
  {
    group: 'BeamNG.drive',
    id: 'beam-big',
    title: 'Big maps and traffic',
    html: `
<h3>Traffic</h3>
<p>Every road in the map comes with an invisible road network that BeamNG's AI uses, so traffic works on all of them. In Freeroam, open the <b>Traffic</b> app (or the radial menu → Traffic) and spawn vehicles.</p>
<h3>Settings for large areas</h3>
<ul>
  <li>Graphics → <b>Draw distance</b>: raise it for wide views, lower it if the frame rate drops.</li>
  <li>Areas over about 8 km per side are resampled onto the largest terrain BeamNG supports (8192²), so the ground gets a little coarser.</li>
  <li>Trees and buildings are single static meshes. If a dense city feels heavy, rebuild with fewer trees or without detailed houses.</li>
</ul>`,
  },
  {
    group: 'Assetto Corsa',
    id: 'ac-install',
    title: 'Install a track in Assetto Corsa',
    html: `
<h3>With Content Manager (easiest)</h3>
<ol><li>Drag the downloaded zip onto the Content Manager window.</li><li>Click <b>Install</b>.</li></ol>
<h3>By hand</h3>
<ol>
  <li>Open the zip. Inside is one folder named after your map (starting with <code>ma_</code>).</li>
  <li>Copy that folder into <code>assettocorsa\\content\\tracks\\</code>.</li>
  <li>Start a <b>Practice</b> session on it.</li>
</ol>
<p>Install <a href="https://acstuff.club/patch/" target="_blank" rel="noopener">Custom Shaders Patch</a> as well. Point-to-point timing, grass and night lights need it.</p>`,
  },
  {
    group: 'Assetto Corsa',
    id: 'ac-csp',
    title: 'Custom Shaders Patch (CSP)',
    html: `
<p>Each track includes <code>extension/ext_config.ini</code>, which CSP reads automatically. It turns on:</p>
<ul>
  <li><b>Grass FX</b> on grass, forest floor and farmland.</li>
  <li><b>Street lights</b> that come on at dusk and light the road.</li>
  <li><b>A-to-B timing</b> for Road-mode tracks (start and finish gates).</li>
</ul>
<p>Install CSP through Content Manager → Settings → Custom Shaders Patch, or from acstuff.club. Use a recent version.</p>`,
  },
  {
    group: 'Assetto Corsa',
    id: 'ac-missing',
    title: 'Track not showing up? 8 fixes',
    html: `
<ol>
  <li><b>Folder depth.</b> It must be <code>content/tracks/ma_name/ma_name.kn5</code>, not <code>content/tracks/ma_name/ma_name/...</code>.</li>
  <li><b>Refresh Content Manager.</b> Press F5 in the track list.</li>
  <li><b>Folder name.</b> Don't rename the folder. The .kn5 inside must keep the same name.</li>
  <li><b>Practice mode.</b> Open-world tracks have no AI line unless you enabled one, so start in Practice, not Race.</li>
  <li><b>Cars face backwards.</b> Rebuild the download with <b>Flip start direction</b> ticked.</li>
  <li><b>Crash on load with an AI line.</b> Delete the track's <code>ai</code> folder. The AI line is experimental.</li>
  <li><b>Very large track.</b> Choose <b>Light</b> terrain mesh, or untick satellite texture, to cut memory.</li>
  <li><b>Check the log.</b> <code>Documents\\Assetto Corsa\\logs\\log.txt</code> names the file that failed.</li>
</ol>`,
  },
  {
    group: 'Assetto Corsa',
    id: 'ac-ai',
    title: 'AI, pits and replay cameras',
    html: `
<h3>Pits and starts</h3>
<p>Every track has 12 pit boxes and 12 grid spots. Area maps put them on the main road nearest the middle. Road-mode maps put them just before the start gate.</p>
<h3>AI opponents (Road mode)</h3>
<p>Tick <b>AI line</b> before downloading. It writes <code>ai/fast_lane.ai</code> from your route, with braking zones worked out from the corners. It's experimental. If AI drives badly, delete the <code>ai</code> folder and record your own lap with CSP's AI line tools.</p>
<h3>Replay cameras</h3>
<p>Road-mode tracks get a trackside TV camera every few hundred meters, switching as the car passes. Press F3 in a replay.</p>`,
  },
  {
    group: 'Building maps',
    id: 'road-mode',
    title: 'Long road tracks',
    html: `
<ol>
  <li>Switch to <b>Road</b>. Click the start, then the finish. The route follows real roads.</li>
  <li>Click more points to steer it onto the roads you want. Drag any point to move it.</li>
  <li><b>Width each side</b> sets how much scenery to build around the road. 150–300 m is plenty for driving, and wider costs time and memory.</li>
  <li>Long routes (50–100 km) work. Pick a coarser terrain detail if the memory estimate turns orange.</li>
</ol>
<p>If routing is unavailable, points are joined with straight lines. Add more points along the road, or retry later.</p>`,
  },
  {
    group: 'Building maps',
    id: 'hardware',
    title: 'Size, detail and your computer',
    html: `
<p>Everything runs on your computer, so there's no fixed size limit. Two things set what's practical:</p>
<ul>
  <li><b>Memory.</b> The estimate under Terrain detail shows roughly how much RAM the build needs. Browsers usually allow a tab 2–4 GB. Stay under about 2 GB for comfort.</li>
  <li><b>Download.</b> Elevation and map data come from free public servers. A 16 km area is a lot of data from them, so be patient, and retry if a server is busy.</li>
</ul>
<p>Coarser detail is fine for big areas. Roads, markings and buildings are separate meshes, so they stay sharp at any terrain detail.</p>`,
  },
  {
    group: 'Building maps',
    id: 'update',
    title: 'Update, rebuild or remove a map',
    html: `
<ul>
  <li><b>Rebuild:</b> open <b>My maps</b>, pick the map, change what you like, build again. Use the same name to replace the old one in game.</li>
  <li><b>Remove from BeamNG:</b> delete the zip from your mods folder.</li>
  <li><b>Remove from Assetto Corsa:</b> delete <code>content/tracks/ma_name</code>.</li>
  <li><b>Better map data:</b> road widths, lanes, bridges, buildings and forests come from OpenStreetMap. Fix them at openstreetmap.org and your next build picks the changes up.</li>
</ul>`,
  },
  {
    group: 'Building maps',
    id: 'real',
    title: "What's real and what isn't",
    html: `
<h3>Real</h3>
<ul>
  <li>Terrain shape from public elevation data (lidar where available, 30 m radar elsewhere, smoothed).</li>
  <li>Every road's path, width, lanes, one-way, bridges and surface, from OpenStreetMap.</li>
  <li>Building footprints and heights, forests, water, rivers, farmland, power lines, mapped street lights and guardrails.</li>
  <li>Traffic lights, stop signs, crosswalks, sidewalks and fences, where they've been mapped (often from street-level photos).</li>
</ul>
<h3>Generated</h3>
<ul>
  <li>Road surfaces are smoothed and the ground is cut and filled around them so they're drivable.</li>
  <li>House roofs, doors, shopfronts and colours are picked to look plausible, not surveyed.</li>
  <li>Kerbs are added along streets in built-up areas.</li>
  <li>Trees are placed inside mapped forests. Guardrails are added on bridges and drop-offs. Street lights are added along town roads.</li>
</ul>
<h3>Not included</h3>
<ul><li>Tunnels, street names, speed-limit and direction signs, and real building facades.</li></ul>`,
  },
];
