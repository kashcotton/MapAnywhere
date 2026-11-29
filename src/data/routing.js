const OSRM = 'https://router.project-osrm.org/route/v1/driving/';

export async function routeWaypoints(waypoints, { signal } = {}) {
  if (waypoints.length < 2) return { latlngs: waypoints.slice(), distance: 0, snapped: false };
  const coords = waypoints.map(([la, lo]) => `${lo.toFixed(6)},${la.toFixed(6)}`).join(';');
  try {
    const res = await fetch(`${OSRM}${coords}?overview=full&geometries=geojson&continue_straight=true`, { signal });
    if (!res.ok) throw new Error(`OSRM ${res.status}`);
    const json = await res.json();
    if (json.code !== 'Ok' || !json.routes?.length) throw new Error(json.message || 'No route');
    const r = json.routes[0];
    return { latlngs: r.geometry.coordinates.map(([lo, la]) => [la, lo]), distance: r.distance, snapped: true };
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    let d = 0;
    for (let k = 1; k < waypoints.length; k++) d += haversine(waypoints[k - 1], waypoints[k]);
    return { latlngs: waypoints.slice(), distance: d, snapped: false };
  }
}

function haversine(a, b) {
  const r = Math.PI / 180;
  const h = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
  return 2 * 6371008 * Math.asin(Math.sqrt(h));
}
