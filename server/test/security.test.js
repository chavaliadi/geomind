const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

const TEST_JWT_SECRET = "security-test-secret-key-at-least-32-chars!";
process.env.JWT_SECRET = TEST_JWT_SECRET;
process.env.ML_INTERNAL_KEY = "test-ml-internal-key";
process.env.ALLOW_LEGACY_GUEST_ID = "false";

let queryHandler = async (sql) => {
  if (sql.includes("SELECT NOW()")) {
    return { rows: [{ now: new Date().toISOString() }] };
  }
  return { rows: [] };
};
const originalPoolQuery = Pool.prototype.query;
const originalPoolConnect = Pool.prototype.connect;
Pool.prototype.query = function mockedQuery(sql, paramsOrCb, maybeCb) {
  const cb = typeof paramsOrCb === "function" ? paramsOrCb : typeof maybeCb === "function" ? maybeCb : null;
  const params = Array.isArray(paramsOrCb) ? paramsOrCb : [];
  const promise = Promise.resolve().then(() => queryHandler(String(sql), params));
  if (cb) {
    promise.then((res) => cb(null, res), (err) => cb(err));
    return undefined;
  }
  return promise;
};
Pool.prototype.connect = async function mockedConnect() {
  return {
    query: this.query.bind(this),
    release: () => {},
  };
};

const request = require("supertest");
const app = require("../src/app");
const { loadEnv } = require("../src/config/env");

function signToken(payload, opts = {}) {
  return jwt.sign(payload, opts.secret ?? TEST_JWT_SECRET, {
    algorithm: "HS256",
    expiresIn: opts.expiresIn ?? "1h",
    issuer: opts.issuer ?? "geomind",
    audience: opts.audience ?? "geomind-client",
  });
}

test.after(() => {
  Pool.prototype.query = originalPoolQuery;
  Pool.prototype.connect = originalPoolConnect;
});

test("security: forged, alg:none, expired, and wrong-claim JWTs are rejected with 401", async () => {
  const forged = signToken({ userId: "mobile_1", source: "mobile" }, { secret: "wrong-secret-key-at-least-32-chars!!" });
  const resForged = await request(app).get("/api/tasks").set("Authorization", `Bearer ${forged}`);
  assert.equal(resForged.status, 401);

  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ userId: "mobile_1", source: "mobile", iss: "geomind", aud: "geomind-client" })).toString("base64url");
  const algNone = `${header}.${payload}.`;
  const resAlgNone = await request(app).get("/api/tasks").set("Authorization", `Bearer ${algNone}`);
  assert.equal(resAlgNone.status, 401);

  const expired = signToken({ userId: "mobile_1", source: "mobile" }, { expiresIn: -10 });
  const resExpired = await request(app).get("/api/tasks").set("Authorization", `Bearer ${expired}`);
  assert.equal(resExpired.status, 401);

  const wrongIss = signToken({ userId: "mobile_1", source: "mobile" }, { issuer: "other-issuer" });
  const resIss = await request(app).get("/api/tasks").set("Authorization", `Bearer ${wrongIss}`);
  assert.equal(resIss.status, 401);
});

test("security: guest session requires signed token from POST /auth/guest; legacy X-Guest-ID rejected by default", async () => {
  const legacyRes = await request(app)
    .get("/api/tasks")
    .set("X-Guest-ID", "guest_1234567890");
  assert.equal(legacyRes.status, 401);

  const guestRes = await request(app).post("/auth/guest").send({});
  assert.equal(guestRes.status, 201);
  assert.match(guestRes.body.userId, /^guest_[0-9a-f-]{36}$/);
  assert.ok(guestRes.body.token);

  queryHandler = async () => ({ rows: [] });
  const authedRes = await request(app)
    .get("/api/tasks")
    .set("Authorization", `Bearer ${guestRes.body.token}`);
  assert.equal(authedRes.status, 200);

  // Legacy mode works only when explicitly enabled
  process.env.ALLOW_LEGACY_GUEST_ID = "true";
  try {
    const legacyAllowed = await request(app)
      .get("/api/tasks")
      .set("X-Guest-ID", "guest_legacy_allowed_123");
    assert.equal(legacyAllowed.status, 200);
  } finally {
    process.env.ALLOW_LEGACY_GUEST_ID = "false";
  }
});

test("security: auth routes validate email/password bounds and resist timing/account enumeration", async () => {
  const badEmail = await request(app)
    .post("/auth/register")
    .send({ email: "not-an-email", password: "validPassword123" });
  assert.equal(badEmail.status, 400);

  const shortPw = await request(app)
    .post("/auth/register")
    .send({ email: "user@example.com", password: "short" });
  assert.equal(shortPw.status, 400);

  const longPw = await request(app)
    .post("/auth/register")
    .send({ email: "user@example.com", password: "a".repeat(73) });
  assert.equal(longPw.status, 400);

  // Login with missing user returns generic 401 (runs dummy bcrypt compare)
  queryHandler = async () => ({ rows: [] });
  const missingUser = await request(app)
    .post("/auth/login")
    .send({ email: "nobody@example.com", password: "validPassword123" });
  assert.equal(missingUser.status, 401);
  assert.equal(missingUser.body.error, "Invalid email or password.");

  // Register duplicate returns generic message without revealing email existence
  queryHandler = async () => {
    const err = new Error("duplicate key");
    err.code = "23505";
    throw err;
  };
  const dupRes = await request(app)
    .post("/auth/register")
    .send({ email: "existing@example.com", password: "validPassword123" });
  assert.equal(dupRes.status, 409);
  assert.equal(dupRes.body.error, "Registration could not be completed.");
});

test("security: rate limiting returns 429 on /auth/login and /location", async () => {
  process.env.RATE_LIMIT_AUTH_EMAIL_MAX = "2";
  process.env.RATE_LIMIT_LOCATION_MAX = "2";
  queryHandler = async () => ({ rows: [] });

  try {
    const email = `ratelimit-${Date.now()}@example.com`;
    for (let i = 0; i < 2; i += 1) {
      const r = await request(app).post("/auth/login").send({ email, password: "validPassword123" });
      assert.equal(r.status, 401);
    }
    const r429 = await request(app).post("/auth/login").send({ email, password: "validPassword123" });
    assert.equal(r429.status, 429);

    const locToken = signToken({ userId: `mobile_rl_${Date.now()}`, source: "mobile" });
    for (let i = 0; i < 2; i += 1) {
      const r = await request(app)
        .post("/location")
        .set("Authorization", `Bearer ${locToken}`)
        .send({ lat: 25.43, lng: 81.77 });
      assert.equal(r.status, 200);
    }
    const loc429 = await request(app)
      .post("/location")
      .set("Authorization", `Bearer ${locToken}`)
      .send({ lat: 25.43, lng: 81.77 });
    assert.equal(loc429.status, 429);
  } finally {
    delete process.env.RATE_LIMIT_AUTH_EMAIL_MAX;
    delete process.env.RATE_LIMIT_LOCATION_MAX;
  }
});

test("security: Zod validation returns 400 on invalid inputs across routes", async () => {
  const token = signToken({ userId: "mobile_val_1", source: "mobile" });

  // Task text > 200
  const longText = await request(app)
    .post("/api/tasks")
    .set("Authorization", `Bearer ${token}`)
    .send({ text: "x".repeat(201) });
  assert.equal(longText.status, 400);

  // Invalid priority
  const badPriority = await request(app)
    .post("/api/tasks")
    .set("Authorization", `Bearer ${token}`)
    .send({ text: "buy milk", priority: "critical" });
  assert.equal(badPriority.status, 400);

  // Invalid radius
  const badRadius = await request(app)
    .post("/api/tasks")
    .set("Authorization", `Bearer ${token}`)
    .send({ text: "buy milk", radius_meters: 99999 });
  assert.equal(badRadius.status, 400);

  // Invalid :id param
  const badId = await request(app)
    .delete("/api/tasks/not-a-number")
    .set("Authorization", `Bearer ${token}`);
  assert.equal(badId.status, 400);

  // Invalid PATCH rating & status
  const badPatch = await request(app)
    .patch("/api/tasks/10")
    .set("Authorization", `Bearer ${token}`)
    .send({ status: "completed", rating: 9 });
  assert.equal(badPatch.status, 400);

  // Invalid coordinates on /location
  const badLoc = await request(app)
    .post("/location")
    .set("Authorization", `Bearer ${token}`)
    .send({ lat: 95, lng: 81.77 });
  assert.equal(badLoc.status, 400);

  // >10 waypoints on /api/optimize-route
  const tooManyWaypoints = Array.from({ length: 11 }, (_, i) => ({
    lat: 25.43 + i * 0.001,
    lng: 81.77,
    name: `Stop ${i}`,
  }));
  const badRoute = await request(app)
    .post("/api/optimize-route")
    .set("Authorization", `Bearer ${token}`)
    .send({ userLat: 25.43, userLng: 81.77, waypoints: tooManyWaypoints });
  assert.equal(badRoute.status, 400);
});

test("security: tenant isolation prevents User A from reading, patching, or deleting User B rows", async () => {
  const tokenA = signToken({ userId: "mobile_userA", source: "mobile" });
  const dbRows = [
    { id: 77, user_id: "mobile_userB", raw_text: "secret task", category: "general", priority: "medium", status: "pending" },
  ];

  queryHandler = async (sql, params) => {
    if (sql.includes("FROM smart_tasks") && sql.includes("WHERE user_id = $1")) {
      return { rows: dbRows.filter((r) => r.user_id === params[0]) };
    }
    if (sql.includes("UPDATE smart_tasks SET status = $1") && sql.includes("AND user_id = $3")) {
      const match = dbRows.find((r) => r.id === params[1] && r.user_id === params[2]);
      return { rows: match ? [match] : [] };
    }
    if (sql.includes("DELETE FROM smart_tasks WHERE id = $1 AND user_id = $2")) {
      const match = dbRows.find((r) => r.id === params[0] && r.user_id === params[1]);
      return { rows: match ? [{ id: match.id }] : [] };
    }
    return { rows: [] };
  };

  const listA = await request(app).get("/api/tasks").set("Authorization", `Bearer ${tokenA}`);
  assert.equal(listA.status, 200);
  assert.equal(listA.body.length, 0);

  const patchA = await request(app)
    .patch("/api/tasks/77")
    .set("Authorization", `Bearer ${tokenA}`)
    .send({ status: "completed" });
  assert.equal(patchA.status, 404);

  const deleteA = await request(app)
    .delete("/api/tasks/77")
    .set("Authorization", `Bearer ${tokenA}`);
  assert.equal(deleteA.status, 404);
});

test("security: DELETE /api/me removes all caller data", async () => {
  const token = signToken({ userId: "mobile_99", source: "mobile" });
  const deletions = [];

  queryHandler = async (sql, params) => {
    if (sql.startsWith("DELETE FROM")) {
      deletions.push({ sql, params });
    }
    return { rows: [] };
  };

  const res = await request(app).delete("/api/me").set("Authorization", `Bearer ${token}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.ok(deletions.some((d) => d.sql.includes("trigger_events") && d.params[0] === "mobile_99"));
  assert.ok(deletions.some((d) => d.sql.includes("user_habits") && d.params[0] === "mobile_99"));
  assert.ok(deletions.some((d) => d.sql.includes("smart_tasks") && d.params[0] === "mobile_99"));
  assert.ok(deletions.some((d) => d.sql.includes("mobile_users") && d.params[0] === 99));
});

test("security: /api/predict and /api/feedback require auth and forward X-Internal-Key", async () => {
  const unauthed = await request(app).post("/api/predict").send({ text: "buy apples" });
  assert.equal(unauthed.status, 401);

  const token = signToken({ userId: "mobile_1", source: "mobile" });
  const originalFetch = globalThis.fetch;
  const seenHeaders = [];

  globalThis.fetch = async (url, init) => {
    seenHeaders.push({ url: String(url), headers: init?.headers || {} });
    if (String(url).endsWith("/predict")) {
      return { ok: true, json: async () => ({ category: "grocery", confidence: 0.95, used_fallback: false }) };
    }
    if (String(url).endsWith("/feedback")) {
      return { ok: true, json: async () => ({ status: "success", message: "Feedback recorded." }) };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  try {
    const predRes = await request(app)
      .post("/api/predict")
      .set("Authorization", `Bearer ${token}`)
      .send({ text: "buy apples" });
    assert.equal(predRes.status, 200);
    assert.equal(predRes.body.category, "grocery");

    const fbRes = await request(app)
      .post("/api/feedback")
      .set("Authorization", `Bearer ${token}`)
      .send({ text: "buy apples", chosen_category: "grocery", rating: 5 });
    assert.equal(fbRes.status, 200);
    assert.equal(fbRes.body.status, "success");

    assert.equal(seenHeaders[0].headers["X-Internal-Key"], "test-ml-internal-key");
    assert.equal(seenHeaders[1].headers["X-Internal-Key"], "test-ml-internal-key");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("security: production env validation fails fast on missing/short JWT_SECRET or missing CORS_ORIGINS", () => {
  assert.throws(
    () =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://user:pass@db:5432/geomind",
        JWT_SECRET: "too-short",
        ML_INTERNAL_KEY: "internal-key",
        CORS_ORIGINS: "https://app.example.com",
      }),
    /JWT_SECRET/
  );

  assert.throws(
    () =>
      loadEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://user:pass@db:5432/geomind",
        JWT_SECRET: "a".repeat(32),
        ML_INTERNAL_KEY: "internal-key",
      }),
    /CORS_ORIGINS/
  );

  // TTL defaults and validation
  const defaults = loadEnv({});
  assert.equal(defaults.JWT_ACCESS_TTL, "1h");
  assert.equal(defaults.JWT_GUEST_TTL, "7d");

  const customTtl = loadEnv({ JWT_ACCESS_TTL: "15m", JWT_GUEST_TTL: "2d" });
  assert.equal(customTtl.JWT_ACCESS_TTL, "15m");
  assert.equal(customTtl.JWT_GUEST_TTL, "2d");

  assert.throws(() => loadEnv({ JWT_ACCESS_TTL: "forever" }), /JWT_ACCESS_TTL/);
  assert.throws(() => loadEnv({ JWT_GUEST_TTL: "0h" }), /JWT_GUEST_TTL/);
});

test("security: /auth/guest and /auth/login honor JWT_ACCESS_TTL and JWT_GUEST_TTL", async () => {
  const bcrypt = require("bcryptjs");
  const passwordHash = await bcrypt.hash("validPassword123", 4);
  queryHandler = async () => ({
    rows: [{ id: 5, email: "ttl@example.com", password: passwordHash }],
  });

  // Defaults: 1h (3600s) and 7d (604800s)
  const guestDefault = await request(app).post("/auth/guest").send({});
  assert.equal(guestDefault.status, 201);
  const decodedGuestDefault = jwt.verify(guestDefault.body.token, TEST_JWT_SECRET, {
    algorithms: ["HS256"],
    issuer: "geomind",
    audience: "geomind-client",
  });
  assert.equal(decodedGuestDefault.exp - decodedGuestDefault.iat, 7 * 24 * 3600);

  const loginDefault = await request(app)
    .post("/auth/login")
    .send({ email: "ttl@example.com", password: "validPassword123" });
  assert.equal(loginDefault.status, 200);
  const decodedLoginDefault = jwt.verify(loginDefault.body.token, TEST_JWT_SECRET, {
    algorithms: ["HS256"],
    issuer: "geomind",
    audience: "geomind-client",
  });
  assert.equal(decodedLoginDefault.exp - decodedLoginDefault.iat, 3600);

  // Overridden TTLs
  process.env.JWT_ACCESS_TTL = "15m";
  process.env.JWT_GUEST_TTL = "2d";
  try {
    const guestCustom = await request(app).post("/auth/guest").send({});
    const decodedGuestCustom = jwt.verify(guestCustom.body.token, TEST_JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "geomind",
      audience: "geomind-client",
    });
    assert.equal(decodedGuestCustom.exp - decodedGuestCustom.iat, 2 * 24 * 3600);

    const loginCustom = await request(app)
      .post("/auth/login")
      .send({ email: "ttl@example.com", password: "validPassword123" });
    const decodedLoginCustom = jwt.verify(loginCustom.body.token, TEST_JWT_SECRET, {
      algorithms: ["HS256"],
      issuer: "geomind",
      audience: "geomind-client",
    });
    assert.equal(decodedLoginCustom.exp - decodedLoginCustom.iat, 15 * 60);
  } finally {
    delete process.env.JWT_ACCESS_TTL;
    delete process.env.JWT_GUEST_TTL;
  }
});

test("security: smart-bundle 500 error does not leak err.message", async () => {
  const token = signToken({ userId: "mobile_err", source: "mobile" });
  queryHandler = async () => {
    throw new Error("SUPER_SECRET_DB_DETAIL");
  };
  const res = await request(app)
    .get("/api/smart-bundle?lat=25.43&lng=81.77")
    .set("Authorization", `Bearer ${token}`);
  assert.equal(res.status, 500);
  assert.equal(res.body.detail, undefined);
  assert.equal(JSON.stringify(res.body).includes("SUPER_SECRET_DB_DETAIL"), false);
});
