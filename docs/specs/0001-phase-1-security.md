# 0001 · Phase 1 Security Hardening

**Status**: In Progress  
**Date**: 2026-12-18  
**Build approach**: Tracer Bullet

## Summary

Harden authentication, request validation, rate limiting, CORS, logging privacy, ML service access, preprocessing consistency, client token storage, and repository hygiene across `server/`, `ml/`, `web/`, and `mobile/` while preserving existing API URLs and response shapes.

## Requirements

- **AC-1 (Guest auth)**: `POST /auth/guest` issues a signed JWT (`source: "guest"`, `userId: "guest_<uuid-v4>"`). Header-only `X-Guest-ID` trust is removed by default (`ALLOW_LEGACY_GUEST_ID=false`), and accepted with a deprecation warning only when `ALLOW_LEGACY_GUEST_ID=true`.
- **AC-2 (JWT hardening)**: All JWT verification specifies `algorithms: ["HS256"]`, `issuer: "geomind"`, `audience: "geomind-client"`. Production boot fails fast if `JWT_SECRET` is missing or `< 32` chars. Mobile login/register tokens expire in `1h`.
- **AC-3 (Auth routes)**: `POST /auth/register` and `POST /auth/login` validate email format and password length `8..72` bytes/chars, always run `bcrypt.compare` (using a dummy hash when user is missing), and return generic error messages.
- **AC-4 (Headers & rate limits)**: `helmet`, configurable `trust proxy` (`TRUST_PROXY`), and `express-rate-limit` protect `/auth/*` (per IP and per email), `/api/*` (per user), and `/location`.
- **AC-5 (Validation)**: `zod` schemas validate every route (`tasks`, `location`, `nearby`, `smart-bundle`, `optimize-route` capped at 10 waypoints, `predict`, `feedback`, `auth`, `:id` params).
- **AC-6 (CORS)**: Production requires `CORS_ORIGINS` with exact origin matches and zero localhost defaults.
- **AC-7 (ML lockdown)**: Web and mobile route `/predict` and `/feedback` through authenticated gateway routes `/api/predict` and `/api/feedback`. ML service requires `X-Internal-Key` (`secrets.compare_digest`) on `/predict`, `/urgency`, `/feedback`, keeps `/health` open, removes wildcard CORS and `reload=True`, and enforces strict Pydantic bounds.
- **AC-8 (Preprocessing skew)**: `ml/preprocessing.py` fails loudly when `GEOMIND_ENV=production` and NLTK corpora are missing (unless `GEOMIND_ALLOW_FALLBACK=1`). Training writes a preprocessing fingerprint (`model_meta.json`); serving refuses to load mismatched models.
- **AC-9 (Errors & privacy)**: Central Express error handler suppresses stack/detail leaks; `/health` omits internal error strings; `pino` replaces `console.*` with redaction of secrets, coordinates, and task text; `DELETE /api/me` deletes all caller data.
- **AC-10 (SQL & hygiene)**: Replace string-built WKT with `ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography`, prove tenant isolation via tests, `git rm --cached ml/uvicorn.log`, ignore `*.log`, add `server/.env.example` + `src/config/env.js`, migrate mobile tokens to `expo-secure-store`, remove unused `@clerk/clerk-expo`, add unbuilt Dockerfiles + README deploy note.

## Decision

- **JWT claims**: `issuer: "geomind"`, `audience: "geomind-client"`, `algorithms: ["HS256"]`. Mobile access tokens (`source: "mobile"`) expire in `1h`. Guest tokens (`source: "guest"`) expire in `7d` so guest sessions survive across app launches without a refresh endpoint.
- **ML gateway proxy**: Add `POST /api/predict` and `POST /api/feedback` behind `protect` + per-user rate limiting + Zod validation; gateway forwards `X-Internal-Key` server-side.
- **Preprocessing fingerprint**: Store SHA-256 fingerprint of preprocessing configuration (`version`, corpus flags, keep words, regex normalization version) in `ml/models/model_meta.json` during `train.py` and verify it in `ml/app.py` lifespan.
- **Env validation**: Introduce `server/src/config/env.js` early (imported by `server/index.js`) using `zod` so Phase 1 has boot-time config validation and Phase 2.1 inherits the exact module path.

## Build plan

1. Install server dependencies (`zod`, `helmet`, `express-rate-limit`, `pino`), implement `src/config/env.js` + `pino` logger, harden `middleware/auth.js` & `routes/auth.js`, add Zod validation, rate limits, central error handler, `DELETE /api/me`, `ST_MakePoint`, and `/api/predict` + `/api/feedback`.
2. Harden `ml/` (`X-Internal-Key`, Pydantic constraints, no wildcard CORS/reload, preprocessing fail-fast + fingerprint), add `ml/tests/` (pytest), and update `web/` & `mobile/` (gateway ML proxy, `expo-secure-store`, guest JWT fetch, remove `@clerk/clerk-expo`).
3. Repo hygiene (`git rm --cached ml/uvicorn.log`, `.gitignore`, `server/.env.example`), security tests, dependency audits, update `docs/security-audit.md`, and add the four unbuilt Dockerfiles + README deploying note in their own commit.
