const pino = require("pino");
const { env } = require("./env");

const logger = pino({
  level: env.LOG_LEVEL,
  redact: {
    paths: [
      "req.headers.authorization",
      'req.headers["x-guest-id"]',
      'req.headers["x-internal-key"]',
      "password",
      "token",
      "secret",
      "email",
      "lat",
      "lng",
      "userLat",
      "userLng",
      "text",
      "raw_text",
      "*.password",
      "*.token",
      "*.secret",
      "*.email",
      "*.lat",
      "*.lng",
      "*.userLat",
      "*.userLng",
      "*.text",
      "*.raw_text",
    ],
    censor: "[REDACTED]",
  },
});

module.exports = logger;
