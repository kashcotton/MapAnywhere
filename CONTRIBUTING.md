# Contributing

Thanks for wanting to help.

## Reporting a problem

Open an issue with:

- the location (a link to the spot on openstreetmap.org, or lat, lon)
- Area or Road mode, size or route, terrain detail and which scenery options were on
- which game and version, and whether you use Custom Shaders Patch (Assetto Corsa)
- screenshots, and the relevant part of `beamng.log` or Assetto Corsa's `log.txt` if the map won't load

If the problem is wrong data (a missing road, a building in the wrong place, a road with the wrong width), it's usually OpenStreetMap. Fixing it there helps everyone.

## Working on the code

```bash
npm install
npm run dev
npm test
```

- Plain JavaScript modules, no framework. Vite for dev and builds.
- Internally everything uses local meters with z up. Each exporter converts to its game's axes.
- `npm test` covers the binary formats (KN5, .ter, fast_lane.ai, PNG) and mesh orientation. Add a test when you touch a writer.
- Keep it client-side. No servers, no API keys, no accounts.

## Pull requests

- Keep each PR to one change.
- Run `npm test` and `npm run build` before opening it.
- If it changes what ends up in game, say what you tested it in.

By contributing you agree your work is released under the [AGPL-3.0](LICENSE).
