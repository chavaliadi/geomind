const app = require("./app");
const { env } = require("./config/env");
const logger = require("./config/logger");
const { closePool } = require("./db/pool");

function startServer() {
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT }, "Server listening");
  });

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, "Shutting down gracefully");

    const forceTimer = setTimeout(() => {
      logger.error("Graceful shutdown timed out; forcing exit");
      process.exit(1);
    }, 10000);
    forceTimer.unref();

    server.close(async (closeErr) => {
      if (closeErr) {
        logger.error({ err: closeErr.message }, "Error closing HTTP server");
      }
      try {
        await closePool();
        logger.info("PostgreSQL pool closed");
        clearTimeout(forceTimer);
        process.exit(closeErr ? 1 : 0);
      } catch (poolErr) {
        logger.error({ err: poolErr.message }, "Error closing PostgreSQL pool");
        clearTimeout(forceTimer);
        process.exit(1);
      }
    });
  }

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  return { server, shutdown };
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
