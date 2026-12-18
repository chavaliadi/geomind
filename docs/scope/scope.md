# Scope: GeoMind Security and Backend Hardening

Hardening GeoMind for production readiness across the Express gateway, FastAPI ML service, React web dashboard, and Expo mobile client without adding new product features.

**Build approach:** Tracer Bullet (ship vertical end to end hardening slices per phase with green tests on every commit).
**Workflow:** Beta (implement, verify behavior, and cover every change with automated tests).

## At a glance

| # | Feature | Phase | Status |
|---|---|---|---|
| A | Existing GeoMind prototype | Foundation | existing |
| 1 | Phase 0 baseline audit and characterization tests | Phase 0 | done |
| 2 | Phase 1 security hardening across gateway, ML, and clients | Phase 1 | in-progress |
| 3 | Phase 2 backend modularization, migrations, and CI | Phase 2 | planned |

## Existing context

### A. Existing GeoMind prototype · existing
Working location aware errand batching prototype across `server/`, `ml/`, `web/`, and `mobile/`. code in `server/`, `ml/`, `web/`, `mobile/`

## Phase 0: Baseline

### 1. Phase 0 baseline audit and characterization tests · done
Record baseline test results, scan git history for leaked secrets, write `docs/security-audit.md`, and add characterization tests before changing application behavior.
**Done when:** baseline tests pass, git history secret scan is clean, `docs/security-audit.md` covers all Phase 1 items, and supertest characterization tests cover tasks, location, smart bundle, and route optimization.
- [x] Run baseline server tests and secret scan
- [x] Write security audit in `docs/security-audit.md`
- [x] Write characterization tests in `server/test/`

## Phase 1: Security

### 2. Phase 1 security hardening · in-progress
Replace header only guest trust with signed guest JWTs, harden JWT verification and auth routes, add Helmet, rate limiting, Zod validation, strict production CORS, ML service lockdown with internal key and gateway proxy, preprocessing fingerprint checks, Pino redaction, `DELETE /api/me`, `ST_MakePoint` queries, repo hygiene, dependency audit fixes, Expo SecureStore migration, security tests, and unbuilt Dockerfiles.
**Done when:** all Phase 1 items (1.1 through 1.15) are implemented, all server and ML tests pass, `docs/security-audit.md` statuses are updated, and no container commands were run locally.
- [x] Design it (spec): `/architect phase-1-security`
- [ ] Build it: `/develop phase-1-security`
  - [ ] Harden server auth, validation, rate limits, CORS, logging, and SQL
  - [ ] Lock down ML service and update web and mobile clients
  - [ ] Repo hygiene, dependency audits, security tests, and Dockerfiles
- [ ] Test it: `/test phase-1-security`
Spec 0001 · code in `server/`, `ml/`, `web/`, `mobile/`

## Phase 2: Backend structure

### 3. Phase 2 backend modularization, migrations, and CI · needs a decision
Split `server/index.js` into modular routes, services, middleware, config, and a shared DB pool; adopt `node-pg-migrate` removing runtime DDL; add pool error handling, `statement_timeout`, and graceful SIGTERM shutdown; batch `/location` proximity queries with atomic updates; add `/healthz`; add GitHub Actions CI validating server tests, ML tests, audit, and Dockerfile builds; update `README.md` and `project_summary.md`.
**Done when:** all characterization and security tests pass unchanged after refactoring, CI workflow is configured, and documentation reflects actual behavior.
- [ ] Design it (spec): `/architect phase-2-backend`
