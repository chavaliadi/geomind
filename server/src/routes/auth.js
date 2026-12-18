const express = require("express");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { pool } = require("../db/pool");
const { env } = require("../config/env");
const logger = require("../config/logger");
const { authCredentialsSchema, validate } = require("../middleware/validate");
const { authEmailLimiter } = require("../middleware/rateLimit");

const authRouter = express.Router();
const meRouter = express.Router();

const DUMMY_BCRYPT_HASH = "$2b$12$9sDWjo4834dv0Gd65CTwtuTU.ScQjKD5vE70ytU5JBXVmzJwfAKOu";
const JWT_COMMON_SIGN_OPTS = {
  algorithm: "HS256",
  issuer: "geomind",
  audience: "geomind-client",
};

if (!env.JWT_SECRET) {
  logger.warn("JWT_SECRET is not set; /auth endpoints cannot issue tokens until configured.");
}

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
authRouter.post("/guest", (req, res) => {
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
authRouter.post("/register", authEmailLimiter, validate(authCredentialsSchema), async (req, res) => {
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
authRouter.post("/login", authEmailLimiter, validate(authCredentialsSchema), async (req, res) => {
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

// DELETE /api/me
meRouter.delete("/", async (req, res) => {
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

module.exports = { authRouter, meRouter };
