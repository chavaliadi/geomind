const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");

process.env.JWT_SECRET = process.env.JWT_SECRET || "phase2-test-secret-at-least-32-characters!";

let queryShouldFail = false;
const originalPoolQuery = Pool.prototype.query;
Pool.prototype.query = function mockedQuery(sql, paramsOrCb, maybeCb) {
  const cb = typeof paramsOrCb === "function" ? paramsOrCb : typeof maybeCb === "function" ? maybeCb : null;
  const promise = Promise.resolve().then(() => {
    if (String(sql).includes("SELECT NOW()") && !queryShouldFail) {
      return { rows: [{ now: new Date().toISOString() }] };
    }
    if (queryShouldFail) {
      throw new Error("DB down");
    }
    return { rows: [] };
  });
  if (cb) {
    promise.then((res) => cb(null, res), (err) => cb(err));
    return undefined;
  }
  return promise;
};

const request = require("supertest");
const app = require("../src/app");
const { pool } = require("../src/db/pool");

test.after(() => {
  Pool.prototype.query = originalPoolQuery;
});

test("phase 2: /healthz returns 200 ok with no DB or ML dependencies", async () => {
  queryShouldFail = true;
  try {
    const res = await request(app).get("/healthz");
    assert.equal(res.status, 200);
    assert.equal(res.body.status, "ok");
    assert.ok(res.body.timestamp);
  } finally {
    queryShouldFail = false;
  }
});

test("phase 2: shared pool has statement_timeout and handles error events without crashing", () => {
  assert.equal(app.locals.pool, pool);
  assert.equal(pool.options.statement_timeout, 10000);
  assert.ok(pool.listenerCount("error") >= 1);

  // Emitting an error event on the pool should be caught by the registered handler
  assert.doesNotThrow(() => {
    pool.emit("error", new Error("Simulated idle client error"));
  });
});
