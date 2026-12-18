const { Pool } = require("pg");
const { env } = require("../config/env");
const logger = require("../config/logger");

logger.info({ databaseConfigured: Boolean(env.DATABASE_URL) }, "Initializing PostgreSQL pool");

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  statement_timeout: 10000,
});

pool.on("error", (err) => {
  logger.error({ err: err.message }, "Unexpected PostgreSQL pool error");
});

// Runtime DDL bootstrap (removed in Commit 8 when node-pg-migrate is adopted)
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

  CREATE TABLE IF NOT EXISTS mobile_users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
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

let closed = false;
async function closePool() {
  if (closed) return;
  closed = true;
  await pool.end();
}

module.exports = { pool, closePool };
