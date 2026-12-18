const express = require("express");
const { pool } = require("../db/pool");
const { env } = require("../config/env");
const logger = require("../config/logger");
const { checkMlHealth } = require("../services/ml");

const router = express.Router();

// Liveness probe (no dependencies)
router.get("/healthz", (req, res) => {
  res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
  });
});

// Readiness probe (checks DB and ML service)
router.get("/health", async (req, res) => {
  const isProd = env.NODE_ENV === "production";
  const healthStatus = {
    status: "healthy",
    timestamp: new Date().toISOString(),
    services: {
      database: "unknown",
      ml_service: "unknown",
      osrm_router: "configured",
      overpass_osm: "configured",
    },
  };

  try {
    const dbResult = await pool.query("SELECT NOW()");
    if (dbResult.rows.length > 0) {
      healthStatus.services.database = "healthy";
    } else {
      healthStatus.services.database = "unhealthy";
      healthStatus.status = "unhealthy";
    }
  } catch (err) {
    logger.error({ err: err.message }, "Health DB check failed");
    healthStatus.services.database = "unhealthy";
    healthStatus.status = "unhealthy";
  }

  try {
    const ml = await checkMlHealth();
    if (ml.ok) {
      healthStatus.services.ml_service = ml.modelLoaded
        ? "healthy"
        : "degraded (models not loaded)";
      if (!ml.modelLoaded) {
        healthStatus.status = "degraded";
      }
    } else {
      healthStatus.services.ml_service = isProd ? "unhealthy" : `unhealthy: HTTP ${ml.status}`;
      healthStatus.status = "unhealthy";
    }
  } catch (err) {
    logger.error({ err: err.message }, "Health ML check failed");
    healthStatus.services.ml_service = "unhealthy";
    healthStatus.status = "unhealthy";
  }

  healthStatus.services.osrm_router = env.OSRM_TRIP_BASE ? "configured (custom)" : "configured (default)";
  healthStatus.services.overpass_osm = "configured (default failover pool)";

  const statusCode = healthStatus.status === "unhealthy" ? 500 : 200;
  res.status(statusCode).json(healthStatus);
});

module.exports = router;
