const express = require("express");
const cors = require("cors");
const helmet = require("helmet");

const { env } = require("./config/env");
const { pool } = require("./db/pool");
const { protect } = require("./middleware/auth");
const { createTaskSchema, validate } = require("./middleware/validate");
const {
  authIpLimiter,
  apiUserLimiter,
  locationLimiter,
} = require("./middleware/rateLimit");
const { errorHandler } = require("./middleware/error");

const { authRouter, meRouter } = require("./routes/auth");
const { tasksRouter, triggerEventsRouter, taskCreateHandler } = require("./routes/tasks");
const locationRoutes = require("./routes/location");
const nearbyRoutes = require("./routes/nearby");
const healthRoutes = require("./routes/health");
const { predictRouter, feedbackRouter } = require("./routes/feedback");
const bundleRoutes = require("./routes/bundles");
const routeRoutes = require("./routes/route");

const app = express();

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

app.locals.pool = pool;

// Health probes (unauthenticated)
app.use("/", healthRoutes);

// Auth endpoints
app.use("/auth", authIpLimiter, authRouter);

// Authenticated /api/* routes
app.use("/api", protect, apiUserLimiter);
app.use("/api/smart-bundle", bundleRoutes);
app.use("/api/optimize-route", routeRoutes);
app.use("/api/tasks", tasksRouter);
app.use("/api/trigger-events", triggerEventsRouter);
app.use("/api/predict", predictRouter);
app.use("/api/feedback", feedbackRouter);
app.use("/api/me", meRouter);

// Legacy/top-level authenticated endpoints (preserved URLs)
app.post("/tasks", protect, apiUserLimiter, validate(createTaskSchema), taskCreateHandler);
app.use("/nearby", protect, apiUserLimiter, nearbyRoutes);
app.use("/location", protect, locationLimiter, locationRoutes);

app.use(errorHandler);

module.exports = app;
