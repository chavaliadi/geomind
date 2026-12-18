const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

function getLimit(envVar, fallback) {
  const parsed = Number(process.env[envVar]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const authIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => getLimit("RATE_LIMIT_AUTH_IP_MAX", 30),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many authentication attempts. Please try again later." },
});

const authEmailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: () => getLimit("RATE_LIMIT_AUTH_EMAIL_MAX", 10),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    if (email) return `email:${email}`;
    return ipKeyGenerator(req.ip || "unknown");
  },
  message: { error: "Too many authentication attempts for this account. Please try again later." },
});

const apiUserLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => getLimit("RATE_LIMIT_API_MAX", 120),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.auth?.userId || ipKeyGenerator(req.ip || "unknown"),
  message: { error: "Too many requests. Please slow down." },
});

const locationLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => getLimit("RATE_LIMIT_LOCATION_MAX", 60),
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: (req) => req.auth?.userId || ipKeyGenerator(req.ip || "unknown"),
  message: { error: "Too many location updates. Please slow down." },
});

module.exports = {
  authIpLimiter,
  authEmailLimiter,
  apiUserLimiter,
  locationLimiter,
};
