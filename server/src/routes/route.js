const express = require("express");
const router = express.Router();
const { optimizeRouteSchema, validate } = require("../middleware/validate");
const {
  parseCoordinate,
  haversine,
  buildFallbackRoute,
  optimizeWaypointRoute,
} = require("../services/osrm");

router.post("/", validate(optimizeRouteSchema), async (req, res) => {
  const { waypoints, userLat: parsedUserLat, userLng: parsedUserLng } = req.body;
  const parsedWaypoints = waypoints.map((w) => ({
    ...w,
    lat: Number(w.lat),
    lng: Number(w.lng),
  }));

  const result = await optimizeWaypointRoute(parsedUserLat, parsedUserLng, parsedWaypoints);
  return res.json(result);
});

module.exports = router;
module.exports.buildFallbackRoute = buildFallbackRoute;
module.exports.haversine = haversine;
module.exports._test = { haversine, buildFallbackRoute, parseCoordinate };
