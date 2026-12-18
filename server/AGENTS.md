# server

## Overview

Express 5 API gateway handling dual-auth (mobile/guest JWT and Clerk), task CRUD, PostGIS proximity triggering, smart errand bundling, and OSRM route optimization.

## Key files

| File | Owns |
|---|---|
| `index.js` | Express app, routes, DB pool, and server startup |
| `middleware/auth.js` | Dual-auth verification middleware |
| `routes/auth.js` | Mobile register/login and guest token endpoints |
| `routes/bundles.js` | Overpass/PostGIS store matching and smart bundle assembly |
| `routes/route.js` | OSRM `/trip` wrapper and Haversine fallback |

## Commands

```bash
cd server && npm test
```

## Conventions

- Uses CommonJS (`type: "commonjs"`), `node:test` + `supertest` for testing.
- All SQL queries must be parameterized (`$1..$N`) and use `ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography`.

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
