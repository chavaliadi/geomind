const jwt = require("jsonwebtoken");
const { ClerkExpressWithAuth } = require("@clerk/clerk-sdk-node");
const { env } = require("../src/config/env");
const logger = require("../src/config/logger");

const JWT_VERIFY_OPTIONS = {
  algorithms: ["HS256"],
  issuer: "geomind",
  audience: "geomind-client",
};

const requireClerkAuth = ClerkExpressWithAuth();

if (!env.JWT_SECRET) {
  logger.warn("JWT_SECRET is not set; mobile and guest JWT auth will reject tokens until configured.");
}

function getJwtHeaderAlg(token) {
  try {
    const [headerB64] = token.split(".");
    if (!headerB64) return null;
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    return typeof header?.alg === "string" ? header.alg : null;
  } catch {
    return null;
  }
}

/**
 * Dual auth middleware:
 *   1. If Authorization Bearer token verifies as a GeoMind HS256 JWT (source: mobile | guest)
 *   2. Optionally legacy X-Guest-ID header ONLY when ALLOW_LEGACY_GUEST_ID=true
 *   3. Otherwise Clerk session verification (when CLERK_SECRET_KEY is configured)
 */
const protect = (req, res, next) => {
  const jwtSecret = process.env.JWT_SECRET || env.JWT_SECRET;
  const allowLegacyGuest =
    process.env.ALLOW_LEGACY_GUEST_ID !== undefined
      ? process.env.ALLOW_LEGACY_GUEST_ID === "true"
      : env.ALLOW_LEGACY_GUEST_ID;

  const authHeader = req.headers["authorization"];
  const token =
    authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;

  if (token) {
    if (jwtSecret) {
      try {
        const decoded = jwt.verify(token, jwtSecret, JWT_VERIFY_OPTIONS);
        if (
          decoded &&
          typeof decoded.userId === "string" &&
          (decoded.source === "mobile" || decoded.source === "guest")
        ) {
          req.auth = { userId: decoded.userId, source: decoded.source };
          return next();
        }
      } catch {
        const alg = getJwtHeaderAlg(token);
        if (!alg || alg.toLowerCase() === "none" || alg === "HS256") {
          return res.status(401).json({ error: "Unauthorized. Invalid token." });
        }
      }
    } else {
      const alg = getJwtHeaderAlg(token);
      if (!alg || alg.toLowerCase() === "none" || alg === "HS256") {
        return res.status(401).json({ error: "Unauthorized. Invalid token." });
      }
    }
  }

  if (allowLegacyGuest) {
    const guestId = req.headers["x-guest-id"];
    if (typeof guestId === "string" && /^guest_[A-Za-z0-9_-]{8,80}$/.test(guestId)) {
      logger.warn(
        { deprecation: "legacy_guest_id" },
        "Deprecated X-Guest-ID header accepted; migrate client to POST /auth/guest"
      );
      req.auth = { userId: guestId, source: "legacy_guest" };
      return next();
    }
  }

  if (!process.env.CLERK_SECRET_KEY) {
    return res.status(401).json({ error: "Unauthorized. Please login." });
  }

  requireClerkAuth(req, res, (err) => {
    if (err) return res.status(401).json({ error: "Auth failed" });
    if (!req.auth || !req.auth.userId) {
      return res.status(401).json({ error: "Unauthorized. Please login." });
    }
    next();
  });
};

module.exports = { protect, JWT_VERIFY_OPTIONS };
