const express = require("express");
const { pool } = require("../db/pool");
const logger = require("../config/logger");
const { evaluateLocationTriggers } = require("../services/trigger");
const { locationBodySchema, validate } = require("../middleware/validate");

const router = express.Router();

router.post("/", validate(locationBodySchema), async (req, res) => {
  const { lat: parsedLat, lng: parsedLng } = req.body;

  try {
    const batches = await evaluateLocationTriggers(pool, req.auth.userId, parsedLat, parsedLng);
    logger.info({ batchCount: batches.length }, "Processed location trigger check");
    res.json({ batches });
  } catch (err) {
    logger.error({ err: err.message }, "Trigger engine error");
    res.status(500).json({ error: "Trigger engine failed" });
  }
});

module.exports = router;
