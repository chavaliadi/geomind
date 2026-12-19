const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");

// Configure test secret before importing app so middleware/auth picks it up
const TEST_JWT_SECRET = process.env.JWT_SECRET || "test-secret-key-must-be-at-least-32-chars!";
process.env.JWT_SECRET = TEST_JWT_SECRET;

// Stub Pool.prototype.query before requiring ../src/app so boot-time queries do not open DB sockets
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

function makeAuthHeader(userId = "mobile_42") {
  const token = jwt.sign(
    { userId, source: "mobile" },
    TEST_JWT_SECRET,
    { expiresIn: "1h", issuer: "geomind", audience: "geomind-client" }
  );
  return `Bearer ${token}`;
}

test.after(() => {
  Pool.prototype.query = originalPoolQuery;
  Pool.prototype.connect = originalPoolConnect;
});

test("characterization: /api/tasks create, list, patch, delete", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/predict")) {
      return { ok: true, json: async () => ({ category: "pharmacy", confidence: 0.92 }) };
    }
    if (String(url).endsWith("/urgency")) {
      return { ok: true, json: async () => ({ urgency_score: 0.75, urgency_reason: "inhaler" }) };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const inserted = {
    id: 101,
    text: "pick up asthma inhaler",
    raw_text: "pick up asthma inhaler",
    category: "pharmacy",
    priority: "high",
    status: "pending",
    triggered_at: null,
    created_at: "2026-01-01T00:00:00.000Z",
    cooldown_minutes: 30,
    radius_meters: 1000,
    urgency_score: 0.75,
    urgency_reason: "inhaler",
  };

  const queries = [];
  queryHandler = async (sql, params) => {
    queries.push({ sql, params });
    if (sql.includes("INSERT INTO smart_tasks")) {
      return { rows: [inserted] };
    }
    if (sql.includes("FROM smart_tasks") && sql.includes("ORDER BY created_at DESC")) {
      return { rows: [inserted] };
    }
    if (sql.includes("UPDATE smart_tasks SET status = $1")) {
      return {
        rows: [{
          id: 101,
          text: inserted.raw_text,
          raw_text: inserted.raw_text,
          category: inserted.category,
          priority: inserted.priority,
          status: params[0],
        }],
      };
    }
    if (sql.includes("INSERT INTO user_habits")) {
      return { rows: [{ id: 1 }] };
    }
    if (sql.includes("DELETE FROM smart_tasks")) {
      return { rows: [{ id: 101 }] };
    }
    return { rows: [] };
  };

  try {
    const auth = makeAuthHeader();

    // 1. Create
    const createRes = await request(app)
      .post("/api/tasks")
      .set("Authorization", auth)
      .send({ text: "pick up asthma inhaler", priority: "high" });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.body.id, 101);
    assert.equal(createRes.body.category, "pharmacy");
    assert.equal(createRes.body.priority, "high");
    assert.equal(createRes.body.urgency_score, 0.75);

    // 2. List
    const listRes = await request(app)
      .get("/api/tasks")
      .set("Authorization", auth);
    assert.equal(listRes.status, 200);
    assert.ok(Array.isArray(listRes.body));
    assert.equal(listRes.body.length, 1);
    assert.equal(listRes.body[0].id, 101);

    // 3. Patch -> completed (records habit)
    const patchRes = await request(app)
      .patch("/api/tasks/101")
      .set("Authorization", auth)
      .send({ status: "completed", chosen_store: "Apollo Pharmacy", rating: 5 });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.status, "completed");
    assert.ok(queries.some((q) => q.sql.includes("INSERT INTO user_habits")));

    // 4. Delete
    const delRes = await request(app)
      .delete("/api/tasks/101")
      .set("Authorization", auth);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.success, true);
    assert.equal(String(delRes.body.id), "101");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("characterization: /location evaluates pending tasks and returns trigger batches", async () => {
  const updatedIds = [];
  const insertedEvents = [];

  queryHandler = async (sql, params) => {
    if (sql.includes("CROSS JOIN LATERAL") && sql.includes("status = 'pending'")) {
      return {
        rows: [
          {
            id: 55,
            category: "grocery",
            priority: "high",
            raw_text: "buy milk",
            radius_meters: 1000,
            user_id: "mobile_42",
            urgency_score: 0.8,
            place_name: "D-Mart Civil Lines",
            distance_m: 180,
          },
        ],
      };
    }
    if (sql.includes("UPDATE smart_tasks") && sql.includes("RETURNING id")) {
      updatedIds.push(...params[0]);
      return { rows: params[0].map((id) => ({ id })) };
    }
    if (sql.includes("INSERT INTO trigger_events")) {
      insertedEvents.push(JSON.parse(params[0]));
      return { rows: [{ id: 1 }] };
    }
    return { rows: [] };
  };

  const res = await request(app)
    .post("/location")
    .set("Authorization", makeAuthHeader())
    .send({ lat: 25.4322, lng: 81.7707 });

  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.batches));
  assert.equal(res.body.batches.length, 1);
  assert.equal(res.body.batches[0].category, "grocery");
  assert.equal(res.body.batches[0].count, 1);
  assert.equal(res.body.batches[0].tasks[0].task_id, 55);
  assert.equal(res.body.batches[0].tasks[0].place, "D-Mart Civil Lines");
  assert.equal(res.body.batches[0].tasks[0].distance_m, 180);
  assert.deepEqual(updatedIds, [55]);
  assert.equal(insertedEvents.length, 1);
});

test("characterization: /api/smart-bundle groups pending tasks, matches Overpass stores, and routes via OSRM", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("overpass")) {
      return {
        ok: true,
        json: async () => ({
          elements: [
            { id: 1, lat: 25.433, lon: 81.771, tags: { name: "Fresh Mart", shop: "supermarket" } },
            { id: 2, lat: 25.434, lon: 81.772, tags: { name: "City Meds", amenity: "pharmacy" } },
          ],
        }),
      };
    }
    if (u.includes("router.project-osrm.org") || u.includes("/trip/")) {
      return {
        ok: true,
        json: async () => ({
          code: "Ok",
          waypoints: [
            { waypoint_index: 0, trip_index: 0 },
            { waypoint_index: 1, trip_index: 1 },
            { waypoint_index: 2, trip_index: 2 },
          ],
          trips: [
            {
              distance: 420,
              duration: 90,
              geometry: {
                coordinates: [
                  [81.7707, 25.4322],
                  [81.771, 25.433],
                  [81.772, 25.434],
                ],
              },
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected fetch URL: ${u}`);
  };

  queryHandler = async (sql) => {
    if (sql.includes("FROM smart_tasks") && sql.includes("status = 'pending'")) {
      return {
        rows: [
          { id: 1, raw_text: "buy apples", category: "grocery", priority: "medium", urgency_score: 0.4, urgency_reason: null },
          { id: 2, raw_text: "pick up prescription", category: "pharmacy", priority: "high", urgency_score: 0.9, urgency_reason: "prescription" },
        ],
      };
    }
    if (sql.includes("FROM user_habits")) {
      return { rows: [] };
    }
    return { rows: [] };
  };

  try {
    const res = await request(app)
      .get("/api/smart-bundle?lat=25.4322&lng=81.7707&radius=2000")
      .set("Authorization", makeAuthHeader());

    assert.equal(res.status, 200);
    assert.equal(res.body.bundles.length, 2);
    assert.equal(res.body.summary.total_tasks, 2);
    assert.equal(res.body.summary.categories_covered, 2);
    assert.equal(res.body.route.osrm_used, true);
    assert.equal(res.body.route.total_distance_m, 420);
    assert.equal(res.body.route.ordered_stops.length, 2);
    assert.ok(Array.isArray(res.body.bundles[0].explainability));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("characterization: /api/optimize-route returns OSRM route and falls back on OSRM error", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({
      code: "Ok",
      waypoints: [
        { waypoint_index: 0, trip_index: 0 },
        { waypoint_index: 1, trip_index: 1 },
      ],
      trips: [
        {
          distance: 300,
          duration: 60,
          legs: [{ distance: 300, duration: 60 }],
          geometry: {
            coordinates: [
              [81.7707, 25.4322],
              [81.772, 25.434],
            ],
          },
        },
      ],
    }),
  });

  try {
    const res = await request(app)
      .post("/api/optimize-route")
      .set("Authorization", makeAuthHeader())
      .send({
        userLat: 25.4322,
        userLng: 81.7707,
        waypoints: [{ lat: 25.434, lng: 81.772, name: "City Meds", category: "pharmacy" }],
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.osrm_used, true);
    assert.equal(res.body.total_distance_m, 300);
    assert.equal(res.body.ordered_stops[0].name, "City Meds");
    assert.equal(res.body.legs.length, 1);

    // Fallback when OSRM fails
    globalThis.fetch = async () => ({ ok: false, status: 503 });
    const fallbackRes = await request(app)
      .post("/api/optimize-route")
      .set("Authorization", makeAuthHeader())
      .send({
        userLat: 25.4322,
        userLng: 81.7707,
        waypoints: [{ lat: 25.434, lng: 81.772, name: "City Meds" }],
      });

    assert.equal(fallbackRes.status, 200);
    assert.equal(fallbackRes.body.osrm_used, false);
    assert.equal(fallbackRes.body.geometry, null);
    assert.equal(fallbackRes.body.ordered_stops[0].name, "City Meds");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
