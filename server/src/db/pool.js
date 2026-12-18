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
