const express = require("express");
const { Pool } = require("pg");
const cors = require("cors");
const helmet = require("helmet");

const { env } = require("./src/config/env");
const logger = require("./src/config/logger");
const { protect } = require("./middleware/auth");
const {
  VALID_CATEGORIES,
  idParamSchema,
  createTaskSchema,
  patchTaskSchema,
  nearbyQuerySchema,
  locationBodySchema,
  predictSchema,
  feedbackSchema,
  validate,
} = require("./src/middleware/validate");
const {
  authIpLimiter,
  apiUserLimiter,
  locationLimiter,
} = require("./src/middleware/rateLimit");
const { errorHandler } = require("./src/middleware/error");

const authRoutes = require("./routes/auth");
const bundleRoutes = require("./routes/bundles");
const routeRoutes = require("./routes/route");

const app = express();
const ML_SERVICE_URL = env.ML_SERVICE_URL;
const DEFAULT_RADIUS_METERS = 1000;
const MAX_RADIUS_METERS = 5000;

if (env.trustProxy !== undefined) {
  app.set("trust proxy", env.trustProxy);
}

app.use(helmet());
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (env.corsOrigins.includes(origin)) return callback(null, true);
      return callback(new Error("Not allowed by CORS"));
    },
    methods: ["GET", "POST", "DELETE", "PATCH"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Guest-ID"],
  })
);
app.use(express.json({ limit: "10kb" }));

// ── DB ────────────────────────────────────────────────────────────────────────
logger.info({ databaseConfigured: Boolean(env.DATABASE_URL) }, "Initializing PostgreSQL pool");

const pool = new Pool({ connectionString: env.DATABASE_URL });
app.locals.pool = pool;

pool.query(`
  CREATE TABLE IF NOT EXISTS user_habits (
    id SERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    category VARCHAR(50),
    item_text TEXT,
    completed_at TIMESTAMP DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS trigger_events (
    id SERIAL PRIMARY KEY,
    user_id TEXT NOT NULL,
    task_id INT REFERENCES smart_tasks(id) ON DELETE CASCADE,
    category VARCHAR(50),
    place_name TEXT,
    distance_m INT,
    radius_meters INT,
    priority VARCHAR(10),
    urgency_score FLOAT,
    reason JSONB DEFAULT '[]'::jsonb,
    triggered_at TIMESTAMPTZ DEFAULT NOW()
  );

  ALTER TABLE user_habits
    ADD COLUMN IF NOT EXISTS store_name TEXT,
    ADD COLUMN IF NOT EXISTS rating INT,
    ADD COLUMN IF NOT EXISTS task_id INT;
`).catch((err) => logger.error({ err: err.message }, "Schema bootstrap failed"));

pool.query("SELECT NOW()", (err, res) => {
  if (err) logger.error({ err: err.message }, "DB connection check failed");
  else logger.info({ dbTime: res.rows[0]?.now }, "DB connected");
});

// ── Mount auth and API protection ─────────────────────────────────────────────
app.use("/auth", authIpLimiter, authRoutes);
app.use("/api", protect, apiUserLimiter);
app.use("/api/smart-bundle", bundleRoutes);
app.use("/api/optimize-route", routeRoutes);

app.get("/health", async (req, res) => {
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
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1500);
    const mlRes = await fetch(`${ML_SERVICE_URL}/health`, { signal: controller.signal });
    clearTimeout(timeoutId);
    if (mlRes.ok) {
      const mlData = await mlRes.json();
      healthStatus.services.ml_service = mlData.model_loaded
        ? "healthy"
        : "degraded (models not loaded)";
      if (!mlData.model_loaded) {
        healthStatus.status = "degraded";
      }
    } else {
      healthStatus.services.ml_service = isProd ? "unhealthy" : `unhealthy: HTTP ${mlRes.status}`;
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

// ── Helper Functions ──────────────────────────────────────────────────────────
function getMlHeaders() {
  const headers = { "Content-Type": "application/json" };
  const key = process.env.ML_INTERNAL_KEY || env.ML_INTERNAL_KEY;
  if (key) headers["X-Internal-Key"] = key;
  return headers;
}

function normalizeRadius(value) {
  const radius = Number(value);
  if (!Number.isFinite(radius) || radius <= 0) return DEFAULT_RADIUS_METERS;
  return Math.min(Math.round(radius), MAX_RADIUS_METERS);
}

function getFallbackCategory(text) {
  const t = text.toLowerCase();
  const keywordMap = {
    clothing: ["shirt", "clothes", "dress", "wear"],
    grocery: ["apple", "milk", "fruit", "vegetable", "grocery", "chips", "snack", "chocolate"],
    pharmacy: ["medicine", "tablet", "pharmacy"],
  };
  for (const [category, keywords] of Object.entries(keywordMap)) {
    if (keywords.some((kw) => t.includes(kw))) return category;
  }
  return "general";
}

async function categorizeTask(text, category_override) {
  if (category_override && VALID_CATEGORIES.includes(category_override)) {
    return category_override;
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);

    const mlResponse = await fetch(`${ML_SERVICE_URL}/predict`, {
      method: "POST",
      headers: getMlHeaders(),
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!mlResponse.ok) throw new Error(`ML status ${mlResponse.status}`);

    const mlData = await mlResponse.json();
    if (mlData?.category && VALID_CATEGORIES.includes(mlData.category)) {
      logger.debug({ category: mlData.category, confidence: mlData.confidence }, "ML categorized task");
      return mlData.category;
    }
    throw new Error("Invalid ML response");
  } catch (err) {
    logger.warn({ err: err.message }, "ML categorize failed, using keyword fallback");
    return getFallbackCategory(text);
  }
}

async function scoreUrgency(text) {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const mlResponse = await fetch(`${ML_SERVICE_URL}/urgency`, {
      method: "POST",
      headers: getMlHeaders(),
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    if (!mlResponse.ok) throw new Error(`Urgency ML status ${mlResponse.status}`);
    const data = await mlResponse.json();
    return {
      urgency_score: data.urgency_score ?? 0.5,
      urgency_reason: data.urgency_reason ?? null,
    };
  } catch (err) {
    logger.warn({ err: err.message }, "Urgency scoring failed, using neutral default");
    return { urgency_score: 0.5, urgency_reason: null };
  }
}

async function evaluateAndTriggerTask(
  task,
  parsedLat,
  parsedLng,
  categoryLastTriggered,
  triggeredCategories,
  batchMap
) {
  const CATEGORY_COOLDOWN_MINUTES = 30;
  const radiusMeters = normalizeRadius(task.radius_meters);

  if (triggeredCategories.includes(task.category)) return;

  if (categoryLastTriggered[task.category]) {
    const diff = (Date.now() - new Date(categoryLastTriggered[task.category])) / 60000;
    if (diff < CATEGORY_COOLDOWN_MINUTES) return;
  }

  if (task.triggered_at) {
    const diff = (Date.now() - new Date(task.triggered_at)) / 60000;
    if (diff < task.cooldown_minutes) return;
  }

  const match = await pool.query(
    `SELECT name,
            ROUND(ST_Distance(
              geom,
              ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
            )) AS distance_m
     FROM places
     WHERE category = $3
       AND (user_id = $5 OR user_id IS NULL)
       AND ST_DWithin(
         geom,
         ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
         $4
       )
     ORDER BY distance_m ASC
     LIMIT 1`,
    [parsedLng, parsedLat, task.category, radiusMeters, task.user_id]
  );

  if (match.rows.length > 0) {
    const distanceM = Number(match.rows[0].distance_m);
    const urgencyScore = Number(task.urgency_score ?? 0.5);
    const formattedCategory = task.category.charAt(0).toUpperCase() + task.category.slice(1);
    const formattedPriority = task.priority.charAt(0).toUpperCase() + task.priority.slice(1);
    const reasons = [
      `${formattedCategory} location is close (${distanceM}m away)`,
      `Inside configured search radius (${radiusMeters}m)`,
      `Priority level: ${formattedPriority}`,
    ];
    if (urgencyScore >= 0.75) {
      reasons.push(`Urgency: High (${(urgencyScore * 100).toFixed(0)}%)`);
    }

    await pool.query(
      `UPDATE smart_tasks SET status = 'triggered', triggered_at = NOW() WHERE id = $1 AND user_id = $2`,
      [task.id, task.user_id]
    );
    await pool.query(
      `INSERT INTO trigger_events
         (user_id, task_id, category, place_name, distance_m, radius_meters, priority, urgency_score, reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
      [
        task.user_id,
        task.id,
        task.category,
        match.rows[0].name,
        distanceM,
        radiusMeters,
        task.priority,
        urgencyScore,
        JSON.stringify(reasons),
      ]
    );
    triggeredCategories.push(task.category);
    if (!batchMap[task.category]) batchMap[task.category] = [];
    batchMap[task.category].push({
      task_id: task.id,
      task: task.raw_text,
      place: match.rows[0].name,
      priority: task.priority,
      distance_m: distanceM,
      urgency_score: urgencyScore,
      reasons,
    });
  }
}

// ── ML Gateway Proxy Routes ───────────────────────────────────────────────────
app.post("/api/predict", validate(predictSchema), async (req, res) => {
  const { text } = req.body;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 2000);
    const mlResponse = await fetch(`${ML_SERVICE_URL}/predict`, {
      method: "POST",
      headers: getMlHeaders(),
      body: JSON.stringify({ text }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!mlResponse.ok) throw new Error(`ML status ${mlResponse.status}`);
    const data = await mlResponse.json();
    return res.json(data);
  } catch (err) {
    logger.warn({ err: err.message }, "Gateway /api/predict failed, returning fallback");
    return res.json({
      category: getFallbackCategory(text),
      confidence: 0.0,
      used_fallback: true,
    });
  }
});

app.post("/api/feedback", validate(feedbackSchema), async (req, res) => {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const mlResponse = await fetch(`${ML_SERVICE_URL}/feedback`, {
      method: "POST",
      headers: getMlHeaders(),
      body: JSON.stringify(req.body),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    if (!mlResponse.ok) {
      logger.warn({ status: mlResponse.status }, "Gateway /api/feedback rejected by ML service");
      return res.status(502).json({ error: "ML feedback service unavailable" });
    }
    const data = await mlResponse.json();
    return res.json(data);
  } catch (err) {
    logger.warn({ err: err.message }, "Gateway /api/feedback failed");
    return res.status(502).json({ error: "ML feedback service unavailable" });
  }
});

// ── Tasks ─────────────────────────────────────────────────────────────────────
app.get("/api/tasks", async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT id, raw_text as text, category, priority, status,
              triggered_at, created_at, cooldown_minutes,
              radius_meters, urgency_score, urgency_reason
       FROM smart_tasks
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [req.auth.userId]
    );
    res.json(result.rows);
  } catch (err) {
    logger.error({ err: err.message }, "Error fetching tasks");
    res.status(500).json({ error: "Failed to fetch tasks" });
  }
});

const taskCreateHandler = async (req, res) => {
  const { text, priority, category_override, radius_meters } = req.body;

  const [category, { urgency_score, urgency_reason }] = await Promise.all([
    categorizeTask(text, category_override),
    scoreUrgency(text),
  ]);

  try {
    const result = await pool.query(
      `INSERT INTO smart_tasks
         (raw_text, category, priority, user_id, radius_meters, urgency_score, urgency_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, raw_text as text, raw_text, category, priority,
                 status, triggered_at, created_at, cooldown_minutes,
                 radius_meters, urgency_score, urgency_reason`,
      [text, category, priority, req.auth.userId, radius_meters, urgency_score, urgency_reason]
    );
    logger.info(
      { taskId: result.rows[0]?.id, category, priority },
      "Task created"
    );
    res.json(result.rows[0]);
  } catch (err) {
    logger.error({ err: err.message }, "Task creation DB error");
    res.status(500).json({ error: "DB error" });
  }
};

app.post("/tasks", protect, apiUserLimiter, validate(createTaskSchema), taskCreateHandler);
app.post("/api/tasks", validate(createTaskSchema), taskCreateHandler);

app.delete(
  "/api/tasks/:id",
  validate(idParamSchema, "params"),
  async (req, res) => {
    const { id } = req.validated.params;
    try {
      const result = await pool.query(
        `DELETE FROM smart_tasks WHERE id = $1 AND user_id = $2 RETURNING id`,
        [id, req.auth.userId]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Task not found" });
      res.json({ success: true, id: String(id) });
    } catch (err) {
      logger.error({ err: err.message }, "Error deleting task");
      res.status(500).json({ error: "Failed to delete task" });
    }
  }
);

app.get("/api/trigger-events", async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT
         COUNT(*)::int AS notifications_triggered,
         ROUND(AVG(distance_m))::int AS avg_distance_m,
         COUNT(DISTINCT category)::int AS categories_triggered,
         MAX(triggered_at) AS last_triggered_at
       FROM trigger_events
       WHERE user_id = $1`,
      [req.auth.userId]
    );

    const byCategory = await pool.query(
      `SELECT category, COUNT(*)::int AS count, ROUND(AVG(distance_m))::int AS avg_distance_m
       FROM trigger_events
       WHERE user_id = $1
       GROUP BY category
       ORDER BY count DESC`,
      [req.auth.userId]
    );

    res.json({ summary: rows[0], by_category: byCategory.rows });
  } catch (err) {
    logger.error({ err: err.message }, "Trigger event stats error");
    res.status(500).json({ error: "Failed to load trigger event stats" });
  }
});

app.patch(
  "/api/tasks/:id",
  validate(idParamSchema, "params"),
  validate(patchTaskSchema),
  async (req, res) => {
    const { id } = req.validated.params;
    const { status, chosen_store, rating } = req.body;

    try {
      const result = await pool.query(
        `UPDATE smart_tasks SET status = $1
         WHERE id = $2 AND user_id = $3
         RETURNING id, raw_text as text, raw_text, category, priority, status`,
        [status, id, req.auth.userId]
      );
      if (!result.rows.length) return res.status(404).json({ error: "Task not found" });

      const task = result.rows[0];
      if (status === "completed") {
        await pool.query(
          `INSERT INTO user_habits (user_id, category, item_text, store_name, rating, task_id, completed_at)
           VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
          [
            req.auth.userId,
            task.category,
            task.raw_text || task.text,
            chosen_store ?? null,
            rating ?? null,
            task.id,
          ]
        );
      }

      logger.info({ taskId: id, status }, "Task updated");
      res.json(task);
    } catch (err) {
      logger.error({ err: err.message }, "Error updating task");
      res.status(500).json({ error: "Failed to update task" });
    }
  }
);

// ── Account / Data Deletion ───────────────────────────────────────────────────
app.delete("/api/me", async (req, res) => {
  const userId = req.auth.userId;
  try {
    await pool.query(`DELETE FROM trigger_events WHERE user_id = $1`, [userId]);
    await pool.query(`DELETE FROM user_habits WHERE user_id = $1`, [userId]);
    await pool.query(`DELETE FROM smart_tasks WHERE user_id = $1`, [userId]);

    if (userId.startsWith("mobile_")) {
      const numericId = Number(userId.slice(7));
      if (Number.isInteger(numericId) && numericId > 0) {
        await pool.query(`DELETE FROM mobile_users WHERE id = $1`, [numericId]);
      }
    }

    logger.info({ userId }, "Deleted user data");
    res.json({ success: true });
  } catch (err) {
    logger.error({ err: err.message }, "Error deleting user data");
    res.status(500).json({ error: "Failed to delete account data" });
  }
});

// ── Nearby ────────────────────────────────────────────────────────────────────
app.get("/nearby", protect, apiUserLimiter, validate(nearbyQuerySchema, "query"), async (req, res) => {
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

// ── Location trigger ──────────────────────────────────────────────────────────
app.post("/location", protect, locationLimiter, validate(locationBodySchema), async (req, res) => {
  const { lat: parsedLat, lng: parsedLng } = req.body;

  try {
    const tasks = await pool.query(
      `SELECT id, category, cooldown_minutes, triggered_at, priority, raw_text,
              radius_meters, user_id, urgency_score
       FROM smart_tasks
       WHERE status = 'pending' AND user_id = $1
       ORDER BY
         CASE priority WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
         created_at DESC`,
      [req.auth.userId]
    );

    const categoryLastTriggered = {};
    const categoryChecks = await pool.query(
      `SELECT category, MAX(triggered_at) as last_triggered
       FROM smart_tasks
       WHERE status = 'triggered' AND user_id = $1
       GROUP BY category`,
      [req.auth.userId]
    );
    categoryChecks.rows.forEach((r) => {
      categoryLastTriggered[r.category] = r.last_triggered;
    });

    const batchMap = {};
    const triggeredCategories = [];

    for (const task of tasks.rows) {
      await evaluateAndTriggerTask(
        task,
        parsedLat,
        parsedLng,
        categoryLastTriggered,
        triggeredCategories,
        batchMap
      );
    }

    const batches = Object.keys(batchMap).map((category) => {
      const order = { high: 1, medium: 2, low: 3 };
      const sorted = batchMap[category].sort((a, b) => order[a.priority] - order[b.priority]);
      return { category, count: sorted.length, tasks: sorted.slice(0, 5) };
    });

    logger.info({ batchCount: batches.length }, "Processed location trigger check");
    res.json({ batches });
  } catch (err) {
    logger.error({ err: err.message }, "Trigger engine error");
    res.status(500).json({ error: "Trigger engine failed" });
  }
});

app.use(errorHandler);

// ── Start ─────────────────────────────────────────────────────────────────────
const PORT = env.PORT;
if (require.main === module) {
  app.listen(PORT, () => logger.info({ port: PORT }, "Server listening"));
}

module.exports = app;
