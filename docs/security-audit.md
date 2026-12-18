# GeoMind Security Audit

**Date:** 2026-12-18  
**Branch:** `phase-1-security` (baseline audited against `main` @ `17a6796`)  
**Baseline `cd server && npm test`:** 10 tests total — 9 passed, 1 skipped (`proximity query matches expected places on known seeded fixture` skipped because local PostgreSQL was unreachable).  
**Git history secret scan:** `gitleaks` not installed; scanned full `git log -p --all` for `sk_`, `pk_`, `JWT_SECRET`, `DATABASE_URL`, `CLERK_SECRET_KEY`, `ML_INTERNAL_KEY`, and `.env` files. **Result:** Clean — only local dev defaults (`postgresql://postgres:postgres@localhost:5434/geomind`), placeholder examples (`user:pass@host:port/geomind`), and an already-removed historical `'SECRET'` fallback were found. No real credentials leaked.

---

## Findings Summary

| ID | Severity | Area | Finding | File / Line | Phase 1 Verification | Status |
|---|---|---|---|---|---|---|
| SEC-01 | **High** | Guest Auth (1.1) | `X-Guest-ID` header trusted solely on regex match; anyone guessing/knowing a `guest_*` ID can read/modify that user's tasks and habits; mobile generates low-entropy `Math.random()` IDs | `server/middleware/auth.js:37-41`, `mobile/services/api.ts:24-30` | **Confirmed** | **Resolved** (`POST /auth/guest` signed JWT, `ALLOW_LEGACY_GUEST_ID=false` default, mobile updated) |
| SEC-02 | **High** | JWT Hardening (1.2) | `jwt.verify()` omits `algorithms`, `issuer`, and `audience`; server boots in production without failing fast when `JWT_SECRET` is missing or `< 32` chars; mobile JWTs live for `30d` | `server/middleware/auth.js:5-9,26-28`, `server/routes/auth.js:11-13,25-30` | **Confirmed** | **Resolved** (`HS256` + `iss`/`aud` enforced, `1h` mobile access token, production boot validation) |
| SEC-03 | **High** | ML Lockdown (1.7) | ML service (`:5001`) has zero authentication on `/predict`, `/urgency`, `/feedback`; `web/` and `mobile/` call ML directly; `app.py` configures `allow_origins=["*"]` with `allow_credentials=True` and `reload=True`; Pydantic schemas lack bounds; zero ML tests | `ml/app.py:59-85,143-221`, `web/src/components/TaskManager.jsx:11,64,108`, `web/src/components/TaskDetail.jsx:69,190`, `web/src/components/Dashboard.jsx:8,46`, `mobile/services/api.ts:4,129,151` | **Confirmed** (Feedback does not auto-train: `ml/train.py:30-32`) | **Resolved** (`X-Internal-Key` via `compare_digest`, gateway proxy `/api/predict` & `/api/feedback`, Pydantic bounds, 8 pytest tests) |
| SEC-04 | **High** | Rate Limiting & Headers (1.4) | Missing `helmet` security headers, missing `express-rate-limit` on `/auth/*`, `/api/*`, and `/location`, and no configurable `trust proxy` | `server/index.js:1-34`, `server/package.json:15-23` | **Confirmed** | **Resolved** (`helmet`, `TRUST_PROXY`, `/auth/*` IP+email, `/api/*` user, `/location` limiters) |
| SEC-05 | **High** | Input Validation (1.5) | Unbounded `waypoints` array forwarded to OSRM; unvalidated `:id` params cause PG `22P02` 500s; `PATCH` `rating` has no 1–5 bounds; `POST /api/tasks` silently defaults invalid `priority`/`category_override` and clamps `radius_meters` without Zod validation | `server/routes/route.js:20-38`, `server/index.js:328-338,369-382,414-449,452-480,483-539`, `server/routes/bundles.js:250-257` | **Confirmed** | **Resolved** (Zod validation on all routes, 10-waypoint cap) |
| SEC-06 | **Med** | Auth Routes (1.3) | No email format validation; password min length 6 with no max 72-byte cap (bcrypt truncation); `POST /auth/login` skips `bcrypt.compare` when user is missing (timing side-channel); `POST /auth/register` returns 409 revealing account existence | `server/routes/auth.js:36-42,58-60,71-89` | **Confirmed** | **Resolved** (Zod email/8–72 byte password, dummy bcrypt hash timing pad, generic error messages) |
| SEC-07 | **Med** | CORS (1.6) | Falls back to `DEFAULT_CORS_ORIGINS` (`localhost:3000..3003`) whenever `CORS_ORIGINS` is unset, even in production | `server/index.js:19-32` | **Confirmed** | **Resolved** (Exact origin allowlist; `CORS_ORIGINS` required in production) |
| SEC-08 | **Med** | Preprocessing Skew (1.8) | `ml/preprocessing.py` silently falls back to `_FALLBACK_STOP_WORDS` and disables lemmatization when NLTK corpora are missing; model `.pkl` files store no preprocessing fingerprint | `ml/preprocessing.py:23-49,64-69`, `ml/train.py:110-120`, `ml/app.py:41-47` | **Confirmed** | **Resolved** (Fail-loud in `GEOMIND_ENV=production`, fingerprint saved to `model_meta.json` and checked at load) |
| SEC-09 | **Med** | Errors & Leaks (1.9) | No central Express error handler; `/api/smart-bundle` leaks `detail: err.message` on 500; `/health` leaks raw `err.message` strings for DB and ML failures | `server/routes/bundles.js:389`, `server/index.js:105,126` | **Confirmed** | **Resolved** (Central error handler, removed `detail: err.message` and `/health` error strings) |
| SEC-10 | **Med** | Logging & Privacy (1.10) | `console.log` logs user coordinates, raw task text, and emails; ML `app.py` logs raw task text at `INFO`; no `DELETE /api/me` endpoint for user data deletion | `server/index.js:346,358,490`, `server/routes/auth.js:52,91`, `ml/app.py:149,174,180,213` | **Confirmed** | **Resolved** (`pino` with redaction, removed PII/coords/text from logs, added `DELETE /api/me`) |
| SEC-11 | **Med** | Dependencies & Token Storage (1.13) | Mobile stores JWTs and guest IDs in plaintext `AsyncStorage` instead of `expo-secure-store`; unused `@clerk/clerk-expo` dependency in `mobile/package.json`; `@clerk/clerk-sdk-node` v4 deprecation status unchecked; `npm audit`/`pip-audit` not run | `mobile/app/_layout.tsx:5,45-46,62-63,70`, `mobile/services/api.ts:1,24-27`, `mobile/package.json:14,16,30`, `server/package.json:16` | **Confirmed** | **Partially Resolved** (`expo-secure-store` & `@clerk/clerk-expo` removed, non-breaking `npm audit fix` applied; `@clerk/clerk-sdk-node` v4 EOL migration & breaking audits awaiting user approval) |
| SEC-12 | **Med** | SQL & Tenant Isolation (1.11) | Spatial queries build WKT strings via `'POINT(' || $1 || ' ' || $2 || ')'` instead of `ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography`. **Refuted (SQL injection / missing `user_id` scoping):** all queries already use `$1..$N` parameters and scope `smart_tasks`, `user_habits`, and `trigger_events` by `user_id`. However, no automated tenant-isolation tests exist | `server/index.js:252,259,317,373,393,400,425,466,471,497,509`, `server/routes/bundles.js:72,176,181,265` | **Partially Confirmed / Refuted** (WKT & missing tests confirmed; SQLi & missing scoping refuted) | **Resolved** (`ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography` everywhere, tenant isolation tests added) |
| SEC-13 | **Med** | Backend Concurrency & Pool (Phase 2) | `server/routes/auth.js:8` creates a separate `pg.Pool`; `/location` runs N+1 queries in a loop and updates `smart_tasks` without `AND status = 'pending'`, allowing double-triggers on concurrent pings; runtime DDL runs at startup | `server/routes/auth.js:8,16-23`, `server/index.js:38,43-70,282-292,520-525` | Deferred to Phase 2 (2.1–2.4) | Deferred (Phase 2) |
| SEC-14 | **Low** | Repo Hygiene (1.12) | `ml/uvicorn.log` is tracked in git; `*.log` is not ignored in `.gitignore`; `server/.env.example` is missing; env vars are not validated with `zod` at boot; `.dockerignore` files missing | `ml/uvicorn.log`, `.gitignore:36-42`, `server/` | **Confirmed** | **Resolved** (`ml/uvicorn.log` untracked, `*.log` ignored, `server/.env.example` & `src/config/env.js` added, `.dockerignore` files added) |
| SEC-15 | **Low** | Testability (Phase 0) | `server/index.js` unconditionally calls `app.listen()` at module top level, preventing supertest import without binding a port | `server/index.js:542-543` | **Confirmed** | **Resolved** (`require.main === module` guard + `module.exports = app`) |

---

## Detailed Phase 1 Verification Notes

- **1.1 Guest sessions:** Confirmed (`server/middleware/auth.js:37-41`). Also confirmed `mobile/services/api.ts:26` uses `Math.random()`.
- **1.2 JWT hardening:** Confirmed (`server/middleware/auth.js:27`, `server/routes/auth.js:25-30`).
- **1.3 Auth routes:** Confirmed (`server/routes/auth.js:36-42,58-60,71-89`).
- **1.4 Rate limiting & headers:** Confirmed (`server/index.js:1-34`, `server/package.json`).
- **1.5 Input validation:** Confirmed (`server/routes/route.js:22-37`, `server/index.js:328-338,369-449,452-480,483-539`, `server/routes/bundles.js:250-257`).
- **1.6 CORS:** Confirmed (`server/index.js:19-32`).
- **1.7 ML service lockdown:** Confirmed (`ml/app.py:59-85,143-221`, `web/src/components/TaskManager.jsx:11,64,108`, `TaskDetail.jsx:69,190`, `Dashboard.jsx:8,46`, `mobile/services/api.ts:4,129,151`). Also confirmed feedback never auto-trains (`ml/train.py:30-32`).
- **1.8 Preprocessing skew:** Confirmed (`ml/preprocessing.py:23-49`, `ml/train.py:110-120`, `ml/app.py:41-47`).
- **1.9 Errors & leaks:** Confirmed (`server/routes/bundles.js:389`, `server/index.js:105,126`).
- **1.10 Logging & privacy:** Confirmed (`server/index.js:346,358,490`, `server/routes/auth.js:52,91`, `ml/app.py:149,174,180,213`).
- **1.11 SQL & tenant isolation:** Parameterization and `user_id` scoping are already present on `smart_tasks`, `user_habits`, and `trigger_events` (refuting missing parameterization/scoping), while string-built `ST_GeogFromText('POINT('||$1||' '||$2||')')` and lack of tenant-isolation tests are confirmed.
- **1.12 Repo hygiene:** Confirmed (`ml/uvicorn.log` tracked, `.gitignore` lacks `*.log`, `server/.env.example` absent, no zod env validation, no `.dockerignore`).
- **1.13 Dependencies:** Confirmed (`mobile/package.json:14`, `mobile/app/_layout.tsx`, `mobile/services/api.ts`).
- **1.14 Security tests:** Confirmed — resolved via `server/test/security.test.js` and `ml/tests/test_security_and_preprocessing.py`.
- **1.15 Docker files:** Confirmed — `server/Dockerfile`, `server/.dockerignore`, `ml/Dockerfile`, `ml/.dockerignore` added (unbuilt; validated via CI in Phase 2.6).

## Dependency Audit Summary (1.13)

- **`@clerk/clerk-sdk-node` (`^4.13.23`)**: **Deprecated / End-of-Support** as of January 10, 2025 (`npm view` notice recommends migrating to `@clerk/express`). Not migrated in Phase 1 per constraint; awaiting user decision.
- **`server/` (`npm audit --omit=dev`)**: 10 vulnerabilities initially -> `npm audit fix --omit=dev` resolved 5 non-breaking issues (`body-parser`, `form-data`, `path-to-regexp`, `proxy-addr`, `semver`). **5 remaining** (1 low, 4 high) in `@clerk/clerk-sdk-node` v4 transitive `cookie` and `js-cookie` (require breaking upgrade).
- **`web/` (`npm audit --omit=dev --package-lock-only`)**: 102 vulnerabilities initially -> resolved 32 non-breaking issues. **70 remaining** (4 low, 48 moderate, 17 high, 1 critical) requiring breaking upgrades (`react-scripts`, `react-router-dom` v7, etc.).
- **`mobile/` (`npm audit --omit=dev --package-lock-only`)**: 47 vulnerabilities initially -> resolved 18 non-breaking issues. **29 remaining** (22 moderate, 7 high) requiring breaking upgrades (`react-native-worklets`, etc.).
- **`ml/`**: `pip-audit` not installed in `.venv`.
