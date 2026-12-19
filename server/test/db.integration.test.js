const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const request = require("supertest");

const TEST_DB_URL = process.env.DATABASE_URL || "postgresql://postgres:postgres@localhost:5434/geomind";
const TEST_JWT_SECRET = process.env.JWT_SECRET || "db-integration-test-secret-at-least-32-chars!";

async function checkDatabaseReachable() {
  const probe = new Pool({ connectionString: TEST_DB_URL, connectionTimeoutMillis: 1500 });
  try {
    const client = await probe.connect();
    await client.query("SELECT PostGIS_Version()");
    client.release();
    return true;
  } catch (err) {
    if (process.env.REQUIRE_DB_TESTS === "1") {
      throw err;
    }
    return false;
  } finally {
    await probe.end();
  }
}

test("PostGIS integration: /location, /nearby, /api/smart-bundle local stores, tenant isolation, and DELETE /api/me", async (t) => {
  const reachable = await checkDatabaseReachable();
  if (!reachable) {
    t.skip("Skipping real PostGIS integration tests: local PostGIS database not reachable");
    return;
  }

  process.env.DATABASE_URL = TEST_DB_URL;
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.ML_INTERNAL_KEY = process.env.ML_INTERNAL_KEY || "ci-ml-internal-key";

  const app = require("../src/app");
  const { pool, closePool } = require("../src/db/pool");
  const originalFetch = globalThis.fetch;

  const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const emailA = `usera_${suffix}@example.com`;
  const emailB = `userb_${suffix}@example.com`;
  const password = "ValidPassword123!";
  let userAId = null;
  let userBId = null;

  // Mock external HTTP (ML /predict, /urgency, Overpass, OSRM) so only real PostGIS runs
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/predict")) {
      return { ok: true, json: async () => ({ category: "grocery", confidence: 0.95 }) };
    }
    if (u.endsWith("/urgency")) {
      return { ok: true, json: async () => ({ urgency_score: 0.8, urgency_reason: "urgent" }) };
    }
    // Force Overpass & OSRM fallback so local PostGIS places table is exercised
    return { ok: false, status: 503 };
  };

  try {
    // 1. Register two real users in mobile_users
    const regA = await request(app).post("/auth/register").send({ email: emailA, password });
    assert.equal(regA.status, 201);
    const tokenA = regA.body.token;
    userAId = `mobile_${regA.body.user.id}`;

    const regB = await request(app).post("/auth/register").send({ email: emailB, password });
    assert.equal(regB.status, 201);
    const tokenB = regB.body.token;
    userBId = `mobile_${regB.body.user.id}`;

    // 2. Seed Prayagraj fixtures for User A (lng=81.7707, lat=25.4322; and far store ~6.8km away)
    await pool.query(
      `INSERT INTO places (user_id, name, category, geom) VALUES
         ($1, 'Prayagraj Near Grocery', 'grocery', ST_SetSRID(ST_MakePoint(81.7707, 25.4322), 4326)::geography),
         ($1, 'Prayagraj Far Grocery',  'grocery', ST_SetSRID(ST_MakePoint(81.8340, 25.4540), 4326)::geography)`,
      [userAId]
    );

    // 3. /nearby: assert ST_MakePoint(lng, lat) argument order using Prayagraj coords
    const nearbyCorrect = await request(app)
      .get("/nearby?lat=25.4322&lng=81.7707&category=grocery&radius=1000")
      .set("Authorization", `Bearer ${tokenA}`);
    assert.equal(nearbyCorrect.status, 200);
    assert.equal(nearbyCorrect.body.length, 1);
    assert.equal(nearbyCorrect.body[0].name, "Prayagraj Near Grocery");
    assert.ok(nearbyCorrect.body[0].distance <= 50);

    // Swapped lat/lng (lat=81.7707, lng=25.4322) must return empty — proves lng/lat order isn't swapped
    const nearbySwapped = await request(app)
      .get("/nearby?lat=81.7707&lng=25.4322&category=grocery&radius=1000")
      .set("Authorization", `Bearer ${tokenA}`);
    assert.equal(nearbySwapped.status, 200);
    assert.equal(nearbySwapped.body.length, 0);

    // 4. Create task for User A, verify /api/smart-bundle hits local_postgis, then /location triggers it
    const taskA1 = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ text: "buy organic milk urgently", priority: "high", radius_meters: 1000 });
    assert.equal(taskA1.status, 200);

    const bundleRes = await request(app)
      .get("/api/smart-bundle?lat=25.4322&lng=81.7707&radius=1000")
      .set("Authorization", `Bearer ${tokenA}`);
    assert.equal(bundleRes.status, 200);
    assert.equal(bundleRes.body.bundles.length, 1);
    assert.equal(bundleRes.body.bundles[0].best_store.name, "Prayagraj Near Grocery");
    assert.equal(bundleRes.body.bundles[0].best_store.source, "local_postgis");

    // /location with swapped lat/lng must return empty — proves ST_MakePoint(lng, lat) order
    const locSwapped = await request(app)
      .post("/location")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ lat: 81.7707, lng: 25.4322 });
    assert.equal(locSwapped.status, 200);
    assert.deepEqual(locSwapped.body.batches, []);

    const locRes = await request(app)
      .post("/location")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ lat: 25.4322, lng: 81.7707 });
    assert.equal(locRes.status, 200);
    assert.equal(locRes.body.batches.length, 1);
    assert.equal(locRes.body.batches[0].tasks[0].task_id, taskA1.body.id);
    assert.equal(locRes.body.batches[0].tasks[0].place, "Prayagraj Near Grocery");

    // Already-triggered case: second /location call must return empty and not duplicate trigger_events
    const locAlreadyTriggered = await request(app)
      .post("/location")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ lat: 25.4322, lng: 81.7707 });
    assert.equal(locAlreadyTriggered.status, 200);
    assert.deepEqual(locAlreadyTriggered.body.batches, []);

    const eventsForA1 = await pool.query(
      `SELECT COUNT(*)::int AS c FROM trigger_events WHERE task_id = $1`,
      [taskA1.body.id]
    );
    assert.equal(eventsForA1.rows[0].c, 1);

    // Concurrent double call: two simultaneous /location requests cannot double-trigger the same task
    await pool.query(
      `INSERT INTO places (user_id, name, category, geom)
       VALUES ($1, 'Prayagraj Near Pharmacy', 'pharmacy', ST_SetSRID(ST_MakePoint(81.7707, 25.4322), 4326)::geography)`,
      [userAId]
    );
    const taskAPharmacy = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ text: "pick up asthma inhaler", priority: "high", category_override: "pharmacy" });
    assert.equal(taskAPharmacy.status, 200);

    const [conc1, conc2] = await Promise.all([
      request(app)
        .post("/location")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ lat: 25.4322, lng: 81.7707 }),
      request(app)
        .post("/location")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ lat: 25.4322, lng: 81.7707 }),
    ]);
    assert.equal(conc1.status, 200);
    assert.equal(conc2.status, 200);
    const triggeredCounts = [conc1.body.batches.length, conc2.body.batches.length].sort();
    assert.deepEqual(triggeredCounts, [0, 1]);

    const pharmacyEvents = await pool.query(
      `SELECT COUNT(*)::int AS c FROM trigger_events WHERE task_id = $1`,
      [taskAPharmacy.body.id]
    );
    assert.equal(pharmacyEvents.rows[0].c, 1);

    // 5. Complete a second task for User A so user_habits also has a row
    const taskA2 = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ text: "buy apples", priority: "medium", category_override: "grocery" });
    assert.equal(taskA2.status, 200);
    const patchA2 = await request(app)
      .patch(`/api/tasks/${taskA2.body.id}`)
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ status: "completed", chosen_store: "Prayagraj Near Grocery", rating: 5 });
    assert.equal(patchA2.status, 200);

    // 6. Seed User B data (task, habit, trigger_event) and verify tenant isolation
    const taskB = await request(app)
      .post("/api/tasks")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ text: "user B secret errand", priority: "low", category_override: "grocery" });
    assert.equal(taskB.status, 200);

    await pool.query(
      `INSERT INTO places (user_id, name, category, geom)
       VALUES ($1, 'User B Store', 'grocery', ST_SetSRID(ST_MakePoint(81.7707, 25.4322), 4326)::geography)`,
      [userBId]
    );
    await request(app)
      .post("/location")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ lat: 25.4322, lng: 81.7707 });
    await request(app)
      .patch(`/api/tasks/${taskB.body.id}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ status: "completed", chosen_store: "User B Store", rating: 4 });

    // Tenant isolation assertions: User B cannot read, patch, or delete User A's rows
    const listB = await request(app).get("/api/tasks").set("Authorization", `Bearer ${tokenB}`);
    assert.equal(listB.status, 200);
    assert.equal(listB.body.some((r) => r.id === taskA1.body.id || r.id === taskA2.body.id), false);

    const patchBOnA = await request(app)
      .patch(`/api/tasks/${taskA2.body.id}`)
      .set("Authorization", `Bearer ${tokenB}`)
      .send({ status: "pending" });
    assert.equal(patchBOnA.status, 404);

    const delBOnA = await request(app)
      .delete(`/api/tasks/${taskA1.body.id}`)
      .set("Authorization", `Bearer ${tokenB}`);
    assert.equal(delBOnA.status, 404);

    // 7. DELETE /api/me deletes ALL rows for User A across all 4 tables, leaving User B intact
    const delMe = await request(app).delete("/api/me").set("Authorization", `Bearer ${tokenA}`);
    assert.equal(delMe.status, 200);
    assert.equal(delMe.body.success, true);

    const numericA = Number(userAId.slice(7));
    const numericB = Number(userBId.slice(7));

    const [tA, hA, eA, uA] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS c FROM smart_tasks WHERE user_id = $1`, [userAId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM user_habits WHERE user_id = $1`, [userAId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM trigger_events WHERE user_id = $1`, [userAId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM mobile_users WHERE id = $1`, [numericA]),
    ]);
    assert.equal(tA.rows[0].c, 0);
    assert.equal(hA.rows[0].c, 0);
    assert.equal(eA.rows[0].c, 0);
    assert.equal(uA.rows[0].c, 0);

    const [tB, hB, eB, uB] = await Promise.all([
      pool.query(`SELECT COUNT(*)::int AS c FROM smart_tasks WHERE user_id = $1`, [userBId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM user_habits WHERE user_id = $1`, [userBId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM trigger_events WHERE user_id = $1`, [userBId]),
      pool.query(`SELECT COUNT(*)::int AS c FROM mobile_users WHERE id = $1`, [numericB]),
    ]);
    assert.equal(tB.rows[0].c, 1);
    assert.equal(hB.rows[0].c, 1);
    assert.equal(eB.rows[0].c, 1);
    assert.equal(uB.rows[0].c, 1);
  } finally {
    globalThis.fetch = originalFetch;
    for (const uid of [userAId, userBId].filter(Boolean)) {
      await pool.query(`DELETE FROM trigger_events WHERE user_id = $1`, [uid]).catch(() => {});
      await pool.query(`DELETE FROM user_habits WHERE user_id = $1`, [uid]).catch(() => {});
      await pool.query(`DELETE FROM smart_tasks WHERE user_id = $1`, [uid]).catch(() => {});
      await pool.query(`DELETE FROM places WHERE user_id = $1`, [uid]).catch(() => {});
      const nid = Number(uid.slice(7));
      if (Number.isInteger(nid)) {
        await pool.query(`DELETE FROM mobile_users WHERE id = $1`, [nid]).catch(() => {});
      }
    }
    await closePool();
  }
});
