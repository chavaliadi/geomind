# 0002 · Phase 2 Backend Structure, Migrations, and CI

**Status**: In Progress  
**Date**: 2026-12-18  
**Build approach**: Tracer Bullet

## Summary

Modularize `server/` into `src/` layers with a single shared PostgreSQL pool, statement timeout, graceful `SIGTERM` shutdown, and `/healthz` liveness probe (Commit 7), followed by `node-pg-migrate` migrations, batched atomic `/location`, GitHub Actions CI with PostGIS, and documentation updates (Commit 8), then refresh tokens (Commit 9).

## Requirements

- **AC-1 (Modular split — 2.1)**: Split `server/index.js` into `src/app.js`, `src/server.js`, `src/config/`, `src/db/pool.js`, `src/routes/`, `src/services/`, and `src/middleware/` while preserving all URLs, response shapes, and keeping characterization + security tests passing unchanged.
- **AC-2 (Pool & shutdown — 2.3)**: Use one shared `pg.Pool` across all routes/services (`auth.js` included) with `pool.on('error')`, `statement_timeout`, and graceful `SIGTERM` shutdown closing the HTTP server and pool.
- **AC-3 (Liveness vs readiness — 2.5)**: Add dependency-free `GET /healthz` returning `200` and keep `GET /health` as readiness. Update `server/Dockerfile` `CMD` to `["node", "src/server.js"]` and add `HEALTHCHECK` using `/healthz`.
- **AC-4 (Migrations & CI — Commit 8)**: Adopt `node-pg-migrate`, remove runtime DDL, add real PostGIS CI tests, and run web build + mobile `tsc` + Dockerfile builds + ML pytest in CI.
- **AC-5 (Refresh tokens — Commit 9)**: Opaque hashed refresh tokens with rotation, reuse detection, logout revocation, and guest identity preservation.

## Build plan

1. **Commit 7**: `src/` split (`app.js`, `server.js`, `db/pool.js`, `routes/*`, `services/*`, `middleware/*`), pool error handler + `statement_timeout` + `SIGTERM` shutdown, `/healthz`, `server/Dockerfile` `CMD` + `HEALTHCHECK`.
2. **Commit 8**: `node-pg-migrate` baseline + incremental migrations, remove runtime DDL, PostGIS CI + real DB integration tests, `route-utils.test.js` real-path update.
3. **Commit 9**: Refresh tokens + mobile client support.
