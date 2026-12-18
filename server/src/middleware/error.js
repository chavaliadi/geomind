const logger = require("../config/logger");

function errorHandler(err, req, res, _next) {
  if (err && err.type === "entity.parse.failed") {
    return res.status(400).json({ error: "Invalid JSON payload" });
  }
  if (err && err.message === "Not allowed by CORS") {
    return res.status(403).json({ error: "Origin not allowed" });
  }
  logger.error(
    { err: { name: err?.name, message: err?.message }, method: req.method, path: req.path },
    "Unhandled request error"
  );
  if (res.headersSent) return;
  res.status(500).json({ error: "Internal server error" });
}

module.exports = { errorHandler };
