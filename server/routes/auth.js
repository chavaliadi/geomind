const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { env } = require("../src/config/env");
const logger = require("../src/config/logger");
const { authCredentialsSchema, validate } = require("../src/middleware/validate");
const { authEmailLimiter } = require("../src/middleware/rateLimit");

const router = express.Router();
const pool = new Pool({ connectionString: env.DATABASE_URL });

const DUMMY_BCRYPT_HASH = "$2b$12$9sDWjo4834dv0Gd65CTwtuTU.ScQjKD5vE70ytU5JBXVmzJwfAKOu";
const JWT_COMMON_SIGN_OPTS = {
  algorithm: "HS256",
  issuer: "geomind",
  audience: "geomind-client",
};

if (!env.JWT_SECRET) {
  logger.warn("JWT_SECRET is not set; /auth endpoints cannot issue tokens until configured.");
}

// Ensure mobile_users table exists (deferred to migrations in Phase 2.2)
pool.query(`
  CREATE TABLE IF NOT EXISTS mobile_users (
    id          SERIAL PRIMARY KEY,
    email       TEXT UNIQUE NOT NULL,
    password    TEXT NOT NULL,
    created_at  TIMESTAMPTZ DEFAULT NOW()
  )
`).catch((err) => logger.error({ err: err.message }, "mobile_users table bootstrap failed"));

function getJwtSecret() {
  return process.env.JWT_SECRET || env.JWT_SECRET;
}

function getAccessTtl() {
  return process.env.JWT_ACCESS_TTL || env.JWT_ACCESS_TTL;
}

function getGuestTtl() {
  return process.env.JWT_GUEST_TTL || env.JWT_GUEST_TTL;
}

const makeMobileToken = (userId, secret) =>
  jwt.sign({ userId: String(userId), source: "mobile" }, secret, {
    ...JWT_COMMON_SIGN_OPTS,
    expiresIn: getAccessTtl(),
  });

const makeGuestToken = (userId, secret) =>
  jwt.sign({ userId: String(userId), source: "guest" }, secret, {
    ...JWT_COMMON_SIGN_OPTS,
    expiresIn: getGuestTtl(),
  });

// POST /auth/guest
router.post("/guest", (req, res) => {
  const secret = getJwtSecret();
  if (!secret) {
    return res.status(503).json({ error: "Guest auth is not configured on the server." });
  }
  const userId = `guest_${crypto.randomUUID()}`;
  const token = makeGuestToken(userId, secret);
  logger.info({ source: "guest" }, "Issued guest session token");
  return res.status(201).json({ token, userId });
});

// POST /auth/register
router.post("/register", authEmailLimiter, validate(authCredentialsSchema), async (req, res) => {
  const { email, password } = req.body;
  const secret = getJwtSecret();
  if (!secret) {
    return res.status(503).json({ error: "Mobile auth is not configured on the server." });
  }

  try {
    const hashed = await bcrypt.hash(password, 12);
    const result = await pool.query(
      `INSERT INTO mobile_users (email, password) VALUES ($1, $2)
       RETURNING id, email, created_at`,
      [email, hashed]
    );
    const user = result.rows[0];
    logger.info({ userId: user.id }, "Mobile user registered");
    res.status(201).json({
      token: makeMobileToken(`mobile_${user.id}`, secret),
      user: { id: user.id, email: user.email },
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Registration could not be completed." });
    }
    logger.error({ err: err.message }, "Register error");
    res.status(500).json({ error: "Registration failed. Please try again." });
  }
});

// POST /auth/login
router.post("/login", authEmailLimiter, validate(authCredentialsSchema), async (req, res) => {
  const { email, password } = req.body;
  const secret = getJwtSecret();
  if (!secret) {
    return res.status(503).json({ error: "Mobile auth is not configured on the server." });
  }

  try {
    const result = await pool.query(
      `SELECT id, email, password FROM mobile_users WHERE email = $1`,
      [email]
    );

    const user = result.rows[0] || null;
    const hashToCheck = user ? user.password : DUMMY_BCRYPT_HASH;
    const match = await bcrypt.compare(password, hashToCheck);

    if (!user || !match) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    logger.info({ userId: user.id }, "Mobile user logged in");
    res.json({
      token: makeMobileToken(`mobile_${user.id}`, secret),
      user: { id: user.id, email: user.email },
    });
  } catch (err) {
    logger.error({ err: err.message }, "Login error");
    res.status(500).json({ error: "Login failed. Please try again." });
  }
});

module.exports = router;
