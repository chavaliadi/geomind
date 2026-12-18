const { env } = require("../config/env");
const logger = require("../config/logger");

const OSRM_TRIP_BASE = env.OSRM_TRIP_BASE;

function parseCoordinate(value, min, max) {
  const num = Number(value);
  return Number.isFinite(num) && num >= min && num <= max ? num : null;
}

function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function buildFallbackRoute(userLat, userLng, waypoints) {
  const fallback = waypoints
    .map((w) => ({
      ...w,
      distance_m: haversine(userLat, userLng, w.lat, w.lng),
      duration_s: null,
      time_min: null,
    }))
    .sort((a, b) => a.distance_m - b.distance_m);

  return {
    ordered_stops: fallback,
    geometry: null,
    total_distance_m: fallback.reduce((s, w) => s + w.distance_m, 0),
    total_time_min: null,
    legs: [],
    osrm_used: false,
  };
}

async function optimizeBundleRoute(userLat, userLng, stops) {
  if (!stops.length) return null;
  try {
    const coords = [[userLng, userLat], ...stops.map((s) => [s.lng, s.lat])];
    const coordStr = coords.map((c) => c.join(",")).join(";");
    const url =
      `${OSRM_TRIP_BASE}/${coordStr}` +
      "?source=first&roundtrip=false&geometries=geojson&overview=full";

    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(tid);

    if (!res.ok) {
      logger.warn({ status: res.status }, "OSRM returned non-OK HTTP status; falling back to Haversine route");
      return buildFallbackRoute(userLat, userLng, stops);
    }
    const data = await res.json();
    if (data.code !== "Ok" || !data.trips?.length) {
      logger.warn({ code: data?.code }, "OSRM returned non-Ok code; falling back to Haversine route");
      return buildFallbackRoute(userLat, userLng, stops);
    }

    const trip = data.trips[0];
    const leafletCoords = trip.geometry.coordinates.map((c) => [c[1], c[0]]);
    const orderedStops = (data.waypoints || [])
      .filter((wp) => wp.waypoint_index > 0)
      .sort((a, b) => a.trip_index - b.trip_index)
      .map((wp) => stops[wp.waypoint_index - 1])
      .filter(Boolean);

    return {
      ordered_stops: orderedStops,
      geometry: leafletCoords,
      total_distance_m: Math.round(trip.distance),
      total_duration_s: Math.round(trip.duration),
      total_time_min: Math.round(trip.duration / 60),
      osrm_used: true,
    };
  } catch (err) {
    logger.warn({ err: err.message }, "OSRM failed; falling back to Haversine route");
    return buildFallbackRoute(userLat, userLng, stops);
  }
}

async function optimizeWaypointRoute(parsedUserLat, parsedUserLng, parsedWaypoints) {
  const allPoints = [
    { lat: parsedUserLat, lng: parsedUserLng, name: "Your Location", isUser: true },
    ...parsedWaypoints,
  ];

  const coordStr = allPoints.map((p) => `${p.lng},${p.lat}`).join(";");
  const url =
    `${OSRM_TRIP_BASE}/${coordStr}` +
    "?source=first&roundtrip=false&geometries=geojson&overview=full&steps=true";

  try {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 12000);
    const osrmRes = await fetch(url, { signal: ctrl.signal });
    clearTimeout(tid);

    if (!osrmRes.ok) {
      throw new Error(`OSRM returned ${osrmRes.status}`);
    }

    const data = await osrmRes.json();
    if (data.code !== "Ok" || !data.trips?.length) {
      return buildFallbackRoute(parsedUserLat, parsedUserLng, parsedWaypoints);
    }

    const trip = data.trips[0];
    const orderedStops = (data.waypoints || [])
      .filter((wp) => wp.waypoint_index > 0)
      .sort((a, b) => a.trip_index - b.trip_index)
      .map((wp) => {
        const original = parsedWaypoints[wp.waypoint_index - 1];
        return original
          ? { ...original, lat: parseFloat(original.lat), lng: parseFloat(original.lng) }
          : null;
      })
      .filter(Boolean);

    const legs = (trip.legs || []).map((leg, i) => ({
      from: i === 0 ? "Your Location" : orderedStops[i - 1]?.name ?? `Stop ${i}`,
      to: orderedStops[i]?.name ?? `Stop ${i + 1}`,
      distance_m: Math.round(leg.distance),
      duration_s: Math.round(leg.duration),
      time_min: Math.round(leg.duration / 60),
    }));

    const geometry = trip.geometry?.coordinates?.map((c) => [c[1], c[0]]) ?? null;

    return {
      ordered_stops: orderedStops,
      geometry,
      total_distance_m: Math.round(trip.distance),
      total_time_min: Math.round(trip.duration / 60),
      legs,
      osrm_used: true,
    };
  } catch (err) {
    logger.error({ err: err.message }, "Route optimizer error");
    return {
      ...buildFallbackRoute(parsedUserLat, parsedUserLng, parsedWaypoints),
      warning: "OSRM unavailable; returned straight-line fallback route.",
    };
  }
}

module.exports = {
  parseCoordinate,
  haversine,
  buildFallbackRoute,
  optimizeBundleRoute,
  optimizeWaypointRoute,
};
