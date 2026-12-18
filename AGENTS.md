# GeoMind

## Stack

- **Monorepo**: `server/` (Express 5 + PostgreSQL/PostGIS), `ml/` (FastAPI + scikit-learn), `web/` (React CRA + Clerk), `mobile/` (Expo 54 + expo-router)
- **Package managers**: `npm` (Node 18+ for `server/`, `web/`, `mobile/`), `pip` (Python 3.12+ for `ml/`)

## Build approach

Tracer Bullet, vertical end to end hardening slices with green tests on every commit.

## Commands

```bash
# Server tests
cd server && npm test

# ML service tests
.venv/bin/python -m pytest ml/tests

# Web build
cd web && npm run build
```

## Specs

Stored in `docs/specs/`. Format: `docs/specs/NNNN-title.md`.

## Rules

- Never log, print, or commit secrets, coordinates, or task text at info level in production.
- Keep existing URLs and response shapes unless `web/` and `mobile/` are updated in the same commit series.
- Never run container commands locally; Dockerfiles are validated in CI only.
- Always parameterize SQL and scope every user query by `user_id`.
- Never drop/rename DB columns or change column types without explicit approval.

## Context files

- [server/AGENTS.md](server/AGENTS.md): Express 5 API gateway, auth, PostGIS queries, and test suite
- [ml/AGENTS.md](ml/AGENTS.md): FastAPI NLP classifier, urgency scorer, and preprocessing pipeline
- [web/AGENTS.md](web/AGENTS.md): React CRA dashboard with Clerk auth and Leaflet maps
- [mobile/AGENTS.md](mobile/AGENTS.md): Expo 54 mobile app with custom JWT and guest auth

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
