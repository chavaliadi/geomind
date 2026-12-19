const test = require("node:test");
const assert = require("node:assert/strict");

const { evaluateLocationTriggers } = require("../src/services/trigger");

test("trigger service executes single batched LATERAL query + atomic UPDATE RETURNING in a transaction", async () => {
  const executedSql = [];
  let released = false;

  const fakeClient = {
    async query(sql, params) {
      executedSql.push({ sql: String(sql), params });
      if (sql.includes("CROSS JOIN LATERAL")) {
        return {
          rows: [
            {
              id: 10,
              category: "grocery",
              priority: "high",
              raw_text: "buy milk",
              radius_meters: 1000,
              user_id: "u1",
              urgency_score: 0.8,
              place_name: "Store A",
              distance_m: 120,
            },
            {
              id: 11,
              category: "grocery",
              priority: "medium",
              raw_text: "buy bread",
              radius_meters: 1000,
              user_id: "u1",
              urgency_score: 0.4,
              place_name: "Store A",
              distance_m: 120,
            },
            {
              id: 12,
              category: "pharmacy",
              priority: "high",
              raw_text: "buy inhaler",
              radius_meters: 1000,
              user_id: "u1",
              urgency_score: 0.9,
              place_name: "Pharmacy B",
              distance_m: 200,
            },
          ],
        };
      }
      if (sql.includes("UPDATE smart_tasks") && sql.includes("status = 'pending'") && sql.includes("RETURNING id")) {
        // Simulate task 10 claimed by this tx, task 12 already claimed concurrently
        return { rows: [{ id: 10 }] };
      }
      return { rows: [] };
    },
    release() {
      released = true;
    },
  };

  const fakePool = {
    async connect() {
      return fakeClient;
    },
  };

  const batches = await evaluateLocationTriggers(fakePool, "u1", 25.4322, 81.7707);

  assert.equal(released, true);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].category, "grocery");
  assert.equal(batches[0].tasks[0].task_id, 10);

  // Verify transaction lifecycle + exact single-batch queries (no per-task loop)
  const queries = executedSql.map((q) => q.sql.trim());
  assert.equal(queries[0], "BEGIN");
  assert.equal(queries.filter((q) => q.includes("CROSS JOIN LATERAL")).length, 1);
  assert.equal(
    queries.filter((q) => q.includes("UPDATE smart_tasks") && q.includes("status = 'pending'") && q.includes("RETURNING id")).length,
    1
  );
  assert.equal(queries.filter((q) => q.includes("INSERT INTO trigger_events")).length, 1);
  assert.equal(queries[queries.length - 1], "COMMIT");

  // Verify (lng, lat) order passed to ST_MakePoint($2, $3)
  const lateralCall = executedSql.find((q) => q.sql.includes("CROSS JOIN LATERAL"));
  assert.deepEqual(lateralCall.params, ["u1", 81.7707, 25.4322]);

  // Verify only task 10 (the one returned by UPDATE ... RETURNING) was inserted into trigger_events
  const insertCall = executedSql.find((q) => q.sql.includes("INSERT INTO trigger_events"));
  const insertedPayload = JSON.parse(insertCall.params[0]);
  assert.equal(insertedPayload.length, 1);
  assert.equal(insertedPayload[0].task_id, 10);
});

test("trigger service rolls back and releases client on error", async () => {
  const executedSql = [];
  let released = false;

  const fakePool = {
    async connect() {
      return {
        async query(sql) {
          executedSql.push(String(sql).trim());
          if (sql.includes("CROSS JOIN LATERAL")) {
            throw new Error("DB error");
          }
          return { rows: [] };
        },
        release() {
          released = true;
        },
      };
    },
  };

  await assert.rejects(() => evaluateLocationTriggers(fakePool, "u1", 25.4322, 81.7707), /DB error/);
  assert.equal(released, true);
  assert.deepEqual(executedSql.slice(0, 3), ["BEGIN", executedSql[1], "ROLLBACK"]);
});
