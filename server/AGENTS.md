# server

## Overview

Express 5 API gateway handling dual-auth (mobile/guest JWT and Clerk), task CRUD, PostGIS proximity triggering, smart errand bundling, ML gateway proxying, and OSRM route optimization.

## Key files

| File | Owns |
|---|---|
| `src/app.js` | Builds and exports Express app with Helmet, strict CORS, rate limits, routes, and error handler |
| `src/server.js` | Entrypoint listening on `env.PORT` with graceful `SIGTERM`/`SIGINT` shutdown |
| `src/config/env.js` | Zod-validated environment configuration |
| `src/config/logger.js` | Pino logger with secret, PII, coordinate, and task-text redaction |
| `src/db/pool.js` | Single shared `pg.Pool` with `statement_timeout` and `pool.on("error")` |
| `src/middleware/auth.js` | Dual-auth verification middleware (HS256 JWT + Clerk) |
| `src/routes/*` | Route handlers (`auth`, `tasks`, `location`, `nearby`, `health`, `feedback`, `bundles`, `route`) |
| `src/services/*` | Domain/integration services (`ml`, `trigger`, `overpass`, `osrm`) |
| `db/migrations/` | `node-pg-migrate` idempotent PostgreSQL + PostGIS migrations |

## Commands

```bash
cd server && npm test
cd server && DATABASE_URL=<url> npm run migrate:up
```

## Conventions

- Uses CommonJS (`type: "commonjs"`), `node:test` + `supertest` for testing.
- All SQL queries must be parameterized (`$1..$N`) and use `ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography`.
- Never add runtime DDL; use `node-pg-migrate` migrations under `db/migrations/` and never run `migrate:down` on a database with data.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
