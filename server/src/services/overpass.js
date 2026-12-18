const { haversine } = require("./osrm");

const OVERPASS_ENDPOINTS = [
  "https://lz4.overpass-api.de/api/interpreter",
  "https://overpass-api.de/api/interpreter",
  "https://z.overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const OSM_TAGS = {
  grocery: ["shop=supermarket", "shop=convenience", "shop=grocery", "shop=food", "amenity=marketplace", "shop=department_store"],
  pharmacy: ["amenity=pharmacy", "shop=chemist", "shop=medical_supply", "healthcare=pharmacy"],
  clothing: ["shop=clothes", "shop=boutique", "shop=fashion", "shop=shoes", "shop=department_store"],
  general: ["shop=mall", "shop=department_store", "shop=general", "amenity=shopping_centre"],
};

function buildOverpassQuery(lat, lng, radiusM, category) {
  const tags = OSM_TAGS[category] || OSM_TAGS.general;
  const clauses = tags
    .map((tag) => {
      const [k, v] = tag.split("=");
      return `nw["${k}"="${v}"](around:${radiusM},${lat},${lng});`;
    })
    .join("\n");
  return `[out:json][timeout:20];\n(\n${clauses}\n);\nout center;`;
}

async function fetchOverpass(query, overallSignal = null) {
  const body = `data=${encodeURIComponent(query)}`;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    if (overallSignal?.aborted) break;
    try {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 12000);
      const onOverallAbort = () => ctrl.abort();
      if (overallSignal) overallSignal.addEventListener("abort", onOverallAbort, { once: true });

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
        signal: ctrl.signal,
      });
      clearTimeout(tid);
      if (overallSignal) overallSignal.removeEventListener("abort", onOverallAbort);
      if (!res.ok) continue;
      return await res.json();
    } catch {
      /* try next endpoint */
    }
  }
  return null;
}

function parseOverpassStores(data, category, userLat, userLng) {
  if (!data?.elements) return [];
  const seen = new Set();
  const stores = [];

  for (const el of data.elements) {
    const elLat = el.lat ?? el.center?.lat;
    const elLng = el.lon ?? el.center?.lon;
    if (!elLat || !elLng) continue;

    const name = el.tags?.name || el.tags?.["name:en"] || "Unnamed Store";
    const bucket = `${name}|${Math.round(elLat * 100)}|${Math.round(elLng * 100)}`;
    if (seen.has(bucket)) continue;
    seen.add(bucket);

    stores.push({
      id: String(el.id),
      name,
      lat: elLat,
      lng: elLng,
      category,
      distance_m: haversine(userLat, userLng, elLat, elLng),
      osm_type: el.tags?.shop || el.tags?.amenity || el.tags?.healthcare || category,
      opening_hours: el.tags?.opening_hours || null,
    });
  }

  return stores.sort((a, b) => a.distance_m - b.distance_m);
}

module.exports = {
  OVERPASS_ENDPOINTS,
  OSM_TAGS,
  buildOverpassQuery,
  fetchOverpass,
  parseOverpassStores,
};
