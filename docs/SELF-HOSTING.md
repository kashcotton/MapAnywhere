# Self-hosting

MapAnywhere is a static site plus one optional endpoint: a cache for OpenStreetMap data.
Everything else (elevation, imagery, routing) is fetched straight from public services by
the browser.

## Map data

Roads, buildings and land cover come from [Overture Maps](https://overturemaps.org) tiles on
Amazon S3 (`src/data/overture.js`). Nothing needs hosting for that: the browser reads the
tiles directly, and the app finds the current release from Overture's catalog.

## The map data cache (backup path)

If Overture can't be reached, the app downloads OpenStreetMap data from the public Overpass
servers instead, which is slow at busy times. The cache stores that data in fixed map tiles, so an area only has to be downloaded
once and every later build of it (by anyone) is close to instant.

The live site runs the cache as a Cloudflare Worker (`worker/index.js`) on the same domain
as the site, using Cloudflare's edge cache. Deploying the repo with `npx wrangler deploy`
gives you the same setup.

### API

Any server that follows this contract can replace the Worker.

```
GET {base}/{z}/{x}/{y}
```

- `z`, `x`, `y`: a web-mercator tile. The app asks for zoom 14 (areas) and 15 (roads), and
  for children down to zoom 17 when a tile is too heavy.
- **200**: Overpass JSON (`{ "elements": [...] }`) for the tile's bounding box, using the query
  from `osmQuery()` in `src/data/osm.js`. It must be complete: no `remark` saying the query
  was cut short.
- **413**: the tile is too heavy for one query. The app then asks for its four children.
- **502 / 503**: upstream failed. The app falls back to Overpass for that tile.
- Anything else, or a non-JSON answer, makes the app stop using the cache for that build and
  go to Overpass directly.
- Send `Access-Control-Allow-Origin: *` if the cache is on a different domain from the site.

### Pointing the app at your own cache

Set `VITE_OSM_CACHE_URL` when building the site:

```bash
VITE_OSM_CACHE_URL=https://osm-cache.example.com/api/osm npm run build
```

The default is `/api/osm` (same domain). Set it to an empty string to turn the cache off and
always use Overpass directly.

### Making first builds fast too

The cache only helps from the second download of a tile. To make first downloads fast,
run your own [Overpass API](https://github.com/drolbr/Overpass-API) (the
`wiktorn/overpass-api` Docker image is the easiest start) loaded with an extract for your
region from [Geofabrik](https://download.geofabrik.de), then put it first in the
`OVERPASS` list in `worker/index.js` (or behind your own cache).

Rough sizes: a single US state needs tens of GB of disk and a few hours to import, the whole
planet a few hundred GB of SSD and a day or more. A
[Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
can expose a machine at home without opening ports.

## Link previews

`VITE_SITE_URL` sets the address used in link-preview tags (`og:image` and friends). Set it
to wherever you host the site.
