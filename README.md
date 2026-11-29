<h1 align="center">MapAnywhere</h1>

<p align="center">
  Turn any real road or town into a map for <b>BeamNG.drive</b> and <b>Assetto Corsa</b>.<br>
  Free, open source, and it runs entirely in your browser.
</p>

<p align="center">
  <a href="https://github.com/kashcotton/mapanywhere/actions/workflows/ci.yml"><img src="https://github.com/kashcotton/mapanywhere/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/BeamNG.drive-level-e8541c" alt="BeamNG.drive">
  <img src="https://img.shields.io/badge/Assetto%20Corsa-track-c8102e" alt="Assetto Corsa">
</p>

<p align="center">
  <b><a href="https://mapanywhere.codelazy.org">mapanywhere.codelazy.org</a></b>
</p>

<p align="center">
  <img src="docs/road-mode.png" alt="Planning a route along US 129, the Tail of the Dragon" width="900">
</p>

Pick a stretch of road or draw a box around a town, hit **Build map**, look at it in 3D, and download it for your sim. No account, no install, no waiting in a queue: the whole thing runs on your own computer using open map and elevation data.

## Features

**Two ways to build**

- **Road**: click a start and a finish and the route snaps to real roads. Click more points to steer it. Choose how much scenery to build on each side.
- **Area**: draw a box of any size, drag its corners, or use the current map view. Works in kilometers or miles.

**What ends up in the map**

- Real terrain from public elevation data, with roads cut into it so they're actually drivable
- Every road from OpenStreetMap with the right width, lanes, bridges and surface (asphalt or dirt), plus lane markings
- Buildings at their mapped heights, with detailed houses (pitched roofs, doors, windows, varied walls)
- Forests, parks, water, rivers, farmland, rail lines
- Guardrails (mapped ones, plus every bridge and roadside drop-off), utility poles with wires, street lights
- Street details where they're mapped (much of it from street-level photos): traffic lights on mast arms facing each approach, stop signs, zebra crosswalks, sidewalks, kerbs that stop at junctions, fences, walls and hedges
- Shopfronts on the ground floor of commercial buildings
- Optional trails and a satellite ground texture

**Per game**

| | BeamNG.drive | Assetto Corsa |
|---|---|---|
| Format | Mod zip, drop in and play | Track folder with a native `.kn5` (no ksEditor needed) |
| Surfaces | Painted terrain: asphalt, gravel, dirt, grass, sand, rock, mud | Physics surfaces: road, grass, dirt, sand, rock, walls |
| Traffic / AI | Road network for AI traffic on every street | AI line for road tracks (experimental) |
| Timing | Spawn point | 12 pits and grid spots, A-to-B timing for road tracks |
| Extras | | Replay cameras, minimap, CSP config with grass and night street lights |

There's also an **Other engines** export (16-bit heightmap, landcover masks, an OBJ of the whole scene and JSON data) for Blender, Unity, Unreal and friends.

<p align="center">
  <img src="docs/preview-3d.png" alt="3D preview of a build near Deals Gap with satellite ground texture" width="900">
</p>

## Using it

Open [mapanywhere.codelazy.org](https://mapanywhere.codelazy.org), then:

1. Search for a place, or just pan the map.
2. Pick **Road** or **Area** and set it up on the map.
3. Choose a terrain detail. The estimate underneath tells you how much memory the build needs and roughly how long it takes.
4. Tick the scenery you want and give the map a name.
5. **Build map**, check it in the 3D preview, then download for your game.

Install instructions and fixes for common problems are in **Guides** inside the app. The short version:

- **BeamNG.drive**: put the zip (don't unzip it) in `%LOCALAPPDATA%\BeamNG\BeamNG.drive\current\mods\`, then Freeroam.
- **Assetto Corsa**: drag the zip onto Content Manager, or extract it into `assettocorsa\content\tracks\`. Install [Custom Shaders Patch](https://acstuff.club/patch/) too.

## Running it yourself

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/kashcotton/mapanywhere.git
cd mapanywhere
npm install
npm run dev      # http://localhost:5173
```

```bash
npm test         # file format and geometry tests
npm run build    # static site in dist/, host it anywhere
```

The build is a static site plus a small Cloudflare Worker (`worker/index.js`) that caches OpenStreetMap data, so an area only has to be downloaded from the public servers once. Pushing to `main` builds and deploys both through `wrangler.jsonc`. The site still works on any static host; without the Worker it just talks to the public servers directly.

Hosting your own copy, pointing it at your own cache, or running your own Overpass server for fast first builds: see [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md).

## How it works

1. **Elevation** comes from [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS Open Data (lidar where it exists, SRTM elsewhere), resampled to a 1 to 8 m grid and smoothed.
2. **Roads, buildings and landcover** come from [Overture Maps](https://overturemaps.org), which combines OpenStreetMap with extra building footprints and is served as tiles straight from Amazon S3, so downloads take seconds and aren't rate limited. If Overture can't be reached, the app falls back to [OpenStreetMap](https://www.openstreetmap.org) through the Overpass API (via a tile cache). Routes are snapped to roads with [OSRM](https://project-osrm.org).
3. **Roads are fitted to the terrain.** Each road follows a blurred copy of the ground so it's smooth to drive, and since height only depends on position, connected roads always meet cleanly. The terrain is then cut and filled around them with sloped shoulders.
4. **Everything becomes geometry** with procedurally painted textures (no third-party art), and gets written straight to each game's own formats: Torque `.ter` and Collada for BeamNG, `.kn5` and `fast_lane.ai` for Assetto Corsa.

Long routes use a frame rotated along the route, so a 50 km road doesn't need a 50 × 50 km grid.

```
src/
  data/     map projection, tile cache, OpenStreetMap download, routing
worker/     Cloudflare Worker: serves the site and caches OpenStreetMap tiles
  build/    world builder (terrain, roads, scenery), meshes, textures
  export/   BeamNG, Assetto Corsa and generic exporters, KN5 / DAE / PNG / OBJ writers
  ui/       3D preview, guides, styles
```

## Limitations

- Elevation data is smoothed, so curbs, ditches and small embankments aren't there.
- Tunnels are skipped. Junctions are overlapping road surfaces, not modelled intersections.
- The Assetto Corsa AI line is generated from the route and is still experimental.
- Builds are limited by your browser's memory (the app warns you).

## Contributing

Bug reports, ideas and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). If a map came out wrong, the most useful thing you can include is the location and the settings you used.

Road widths, lanes, buildings and forests all come from OpenStreetMap, so fixing them [there](https://www.openstreetmap.org) improves every future build.

## Credits

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors and [Overture Maps Foundation](https://overturemaps.org), ODbL
- Elevation: [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen, USGS, SRTM and others)
- Base map: [OpenFreeMap](https://openfreemap.org) / OpenMapTiles
- Routing: [OSRM](https://project-osrm.org)
- Satellite imagery: Esri World Imagery, for personal, non-commercial use

If you share a map you made, keep the OpenStreetMap and Overture credit with it.

Not affiliated with BeamNG GmbH or Kunos Simulazioni.

## License

[GNU AGPL-3.0](LICENSE). You're free to use, change and share MapAnywhere. If you run a modified version as a public website, you have to publish your changes under the same license. Maps you make with it are yours.
