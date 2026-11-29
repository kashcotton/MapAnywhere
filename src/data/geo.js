const R_EARTH = 6378137;

export function makeProjection(lat0, lon0, rot = 0) {
  const rad = Math.PI / 180;
  const mLat = 111132.92 - 559.82 * Math.cos(2 * lat0 * rad) + 1.175 * Math.cos(4 * lat0 * rad);
  const mLon = 111412.84 * Math.cos(lat0 * rad) - 93.5 * Math.cos(3 * lat0 * rad);
  const c = Math.cos(rot), s = Math.sin(rot);
  return {
    lat0, lon0, rot,
    toLocal(lat, lon) {
      const e = (lon - lon0) * mLon, n = (lat - lat0) * mLat;
      return [e * c + n * s, -e * s + n * c];
    },
    toLatLon(x, y) {
      const e = x * c - y * s, n = x * s + y * c;
      return [lat0 + n / mLat, lon0 + e / mLon];
    },
    bboxOfRect(hx, hy, pad = 0) {
      let s_ = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
      for (const [x, y] of [[-hx - pad, -hy - pad], [hx + pad, -hy - pad], [hx + pad, hy + pad], [-hx - pad, hy + pad]]) {
        const [la, lo] = this.toLatLon(x, y);
        s_ = Math.min(s_, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo);
      }
      return { s: s_, w, n, e };
    },
  };
}

export function routeFrame(latlngs, margin) {
  const lat0 = latlngs.reduce((a, p) => a + p[0], 0) / latlngs.length;
  const lon0 = latlngs.reduce((a, p) => a + p[1], 0) / latlngs.length;
  const p0 = makeProjection(lat0, lon0, 0);
  const pts = latlngs.map(([la, lo]) => p0.toLocal(la, lo));
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of pts) { sxx += x * x; syy += y * y; sxy += x * y; }
  const rot = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const p1 = makeProjection(lat0, lon0, rot);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [la, lo] of latlngs) {
    const [x, y] = p1.toLocal(la, lo);
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const [cLat, cLon] = p1.toLatLon((x0 + x1) / 2, (y0 + y1) / 2);
  return {
    proj: makeProjection(cLat, cLon, rot),
    hx: (x1 - x0) / 2 + margin,
    hy: (y1 - y0) / 2 + margin,
  };
}

export function distanceM(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(h));
}

export function lonToTileX(lon, z) {
  return ((lon + 180) / 360) * 2 ** z;
}
export function latToTileY(lat, z) {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z;
}
export function tileXToLon(x, z) {
  return (x / 2 ** z) * 360 - 180;
}
export function tileYToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / 2 ** z;
  return (180 / Math.PI) * Math.atan(Math.sinh(n));
}
export function metersPerPixel(lat, z) {
  return (Math.cos((lat * Math.PI) / 180) * 2 * Math.PI * R_EARTH) / (256 * 2 ** z);
}
