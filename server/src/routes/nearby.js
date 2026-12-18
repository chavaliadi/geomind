const express = require("express");
const { pool } = require("../db/pool");
const logger = require("../config/logger");
const { nearbyQuerySchema, validate } = require("../middleware/validate");

const router = express.Router();

router.get("/", validate(nearbyQuerySchema, "query"), async (req, res) => {
  const { lat: parsedLat, lng: parsedLng, category, radius } = req.validated.query;

  try {
    const result = await pool.query(
      `SELECT name, category, price_level, rating,
              ST_Y(geom::geometry) as lat,
              ST_X(geom::geometry) as lng,
              ROUND(ST_Distance(
                geom,
                ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
              )) AS distance
       FROM places
       WHERE category = $3
         AND (user_id = $4 OR user_id IS NULL)
         AND ST_DWithin(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography, $5)
       ORDER BY distance ASC`,
      [parsedLng, parsedLat, category, req.auth.userId, radius]
    );
    res.json(result.rows);
  } catch (err) {
    logger.error({ err: err.message }, "Geo query error");
    res.status(500).json({ error: "Geo query failed" });
  }
});

module.exports = router;
