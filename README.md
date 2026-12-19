# GeoMind

**Errand batching and route optimization.** Type tasks in plain language — *"pick up asthma inhaler before dinner"* — and GeoMind infers what kind of place you need, groups tasks that share a destination type, finds real stores nearby, and computes an efficient visit order.

> **Status:** working prototype. The web dashboard and backend are functional end to end. Proactive background reminders are **not** implemented — see [Known limitations](#known-limitations) before evaluating this as a finished product.

<!-- TODO: add live demo link + 60s screen recording here -->

---

## What this project is actually about

The interesting engineering here isn't the text classifier — it's the orchestration layer around it. Every external dependency in the request path can fail, and the system is built so that none of them take the product down:

| Dependency | Failure mode | What happens |
|---|---|---|
| Overpass OSM (live store data) | Outage, rate limit, timeout | Falls back to locally stored POIs in PostGIS; whole-request deadline caps the wait at 8s |
| OSRM (route optimization) | Non-200, malformed payload, socket error | Falls back to Haversine-ordered route; the response flags which router produced it, and the user is told |
| ML service (categorization) | Low confidence (<0.60) | Cosine similarity against category centroids assigns a label rather than failing |

The response also carries an `explainability` array so the user sees *why* a store was chosen — distance, urgency, prior visits, and whether the route came from the real router or the estimate.

### Spatial indexing: a bug worth describing

The proximity query compares a `geometry` column against `ST_GeogFromText(...)`, which forces a `geom::geography` cast. A plain `GIST (geom)` index **cannot serve that cast** — so every location check was silently doing a full sequential scan.

Benchmarked on 100,018 rows (Prayagraj bounding box, synthetic):

```
Before:  Parallel Seq Scan on places     1,135.94 ms
After:   Bitmap Index Scan on idx_places_geom   70.53 ms
```

~16x faster. Fixed by migrating `places.geom` to `geography(Point, 4326)` so the column index is used natively, rather than adding an expression index and requiring every future query to remember the cast syntax.

Raw plans: [`docs/perf/explain-before.txt`](docs/perf/explain-before.txt) · [`docs/perf/explain-after.txt`](docs/perf/explain-after.txt)

---

## Architecture

```mermaid
graph TD
    subgraph Clients
        Web["React Dashboard<br/>(Clerk auth, Leaflet)"]
        Mobile["Expo Client<br/>(JWT + guest auth)"]
    end

    subgraph Backend ["Express Gateway :3000"]
        AuthMid["Dual-Auth Middleware<br/>Clerk / JWT / Guest"]
        TaskEnd["Task Router"]
        BundleRouter["Errand Bundler"]
        GeoTrigger["PostGIS Proximity Engine"]
    end

    DB[(PostgreSQL + PostGIS)]

    subgraph MLService ["FastAPI ML Service :5001"]
        MLApp["Classifier + Urgency Scorer"]
    end

    subgraph External
        OSRM["OSRM /trip (TSP)"]
        Overpass["Overpass OSM"]
    end

    Web & Mobile --> AuthMid
    AuthMid --> TaskEnd & BundleRouter & GeoTrigger
    TaskEnd & BundleRouter & GeoTrigger --> DB
    TaskEnd --> MLApp
    BundleRouter -.->|fallback to DB| OSRM
    BundleRouter -.->|fallback to DB| Overpass
```

### Component responsibilities

**Server gateway (`server/`)**
Responsible for client authentication, task CRUD operations, live location proximity triggering, ML gateway proxying (`/api/predict`, `/api/feedback`), and orchestrating the smart bundle recommendation pipeline. It serves as the single entry point for both web and mobile clients, handling communication with PostgreSQL via a single shared pool, delegating NLP categorization to the FastAPI service with `X-Internal-Key`, querying live OpenStreetMap nodes via Overpass, and requesting TSP routes from OSRM.
- **Main files:** [`server/src/app.js`](server/src/app.js), [`server/src/server.js`](server/src/server.js), [`server/src/db/pool.js`](server/src/db/pool.js), [`server/src/middleware/auth.js`](server/src/middleware/auth.js), [`server/src/routes/bundles.js`](server/src/routes/bundles.js), [`server/src/routes/route.js`](server/src/routes/route.js), [`server/src/routes/auth.js`](server/src/routes/auth.js), [`server/src/services/trigger.js`](server/src/services/trigger.js)
- **Protocols:** Inbound HTTP/REST on port 3000 (JSON); outbound PostgreSQL wire protocol via `pg` connection pool (`statement_timeout: 10000`); outbound HTTP to FastAPI (:5001), Overpass API, and OSRM demo server.
- **Reader note:** Schema instantiation is managed through idempotent `node-pg-migrate` migrations in `server/db/migrations/` (no runtime DDL on startup).

**ML service (`ml/`)**
Responsible for predicting task categories (`grocery`, `pharmacy`, `clothing`, `general`) and scoring task urgency (0.0 to 1.0) from raw task strings. It runs an offline-trained TF-IDF vectorizer and Logistic Regression pipeline with a centroid similarity fallback for low-confidence inferences, and records user corrections to disk.
- **Main files:** [`ml/app.py`](ml/app.py), [`ml/train.py`](ml/train.py), [`ml/preprocessing.py`](ml/preprocessing.py), [`ml/similarity.py`](ml/similarity.py), [`ml/evaluate.py`](ml/evaluate.py), [`ml/config.py`](ml/config.py)
- **Protocols:** Inbound HTTP/REST on port 5001 via FastAPI/Uvicorn (JSON), authenticated via `X-Internal-Key` (`secrets.compare_digest`).
- **Reader note:** Model binaries (`.pkl`) are not committed to git and are not trained automatically on startup. If `train.py` has not been run manually (or if `model_meta.json`'s preprocessing fingerprint mismatches), the service boots, reports `status: "degraded"` on `/health`, and returns 503 on `/predict`, causing the Express gateway to fall back to keyword matching / `"general"`.

**Web dashboard (`web/`)**
Responsible for providing a desktop management interface for tasks, errand bundles, interactive Leaflet route visualization, and historical analytics.
- **Main files:** [`web/src/App.jsx`](web/src/App.jsx), [`web/src/components/TaskManager.jsx`](web/src/components/TaskManager.jsx), [`web/src/components/SmartBundle.jsx`](web/src/components/SmartBundle.jsx), [`web/src/components/GeoMap.jsx`](web/src/components/GeoMap.jsx), [`web/src/components/Dashboard.jsx`](web/src/components/Dashboard.jsx)
- **Protocols:** Inbound user browser interactions; outbound HTTPS to Express gateway (:3000) using Axios with Clerk session bearer tokens (including `/api/predict` and `/api/feedback`); outbound HTTPS to CartoDB tile servers for map tiles.
- **Reader note:** Web authentication relies completely on Clerk UI components and third-party servers; unauthenticated users cannot access core web dashboard features without an active Clerk session.

**Mobile client (`mobile/`)**
Responsible for errand management on iOS and Android devices, providing task creation with gateway-backed ML suggestions, a task list with batch actions, and store inspection.
- **Main files:** [`mobile/app/_layout.tsx`](mobile/app/_layout.tsx), [`mobile/app/index.tsx`](mobile/app/index.tsx), [`mobile/app/tasks/index.tsx`](mobile/app/tasks/index.tsx), [`mobile/app/tasks/[id].tsx`](mobile/app/tasks/[id].tsx), [`mobile/services/api.ts`](mobile/services/api.ts)
- **Protocols:** Outbound HTTP to Express gateway (:3000) using Fetch API with signed mobile or guest JWTs (`Authorization: Bearer ...`) stored in `expo-secure-store`.
- **Reader note:** `mobile/services/api.ts` defaults to `http://localhost:3000`, so the app will not reach the backend from a physical device or Android emulator without setting `EXPO_PUBLIC_API_URL` in `.env` to the host machine's LAN IP. Additionally, maps are rendered by injecting an HTML string with Leaflet into a `react-native-webview` rather than using native map components.

**Database layer (`PostgreSQL + PostGIS`)**
Responsible for persistent storage of tasks, seeded and discovered places, trigger event audit logs, user store preferences, mobile user accounts, and spatial proximity calculations.
- **Main files:** [`server/db/migrations/`](server/db/migrations), [`server/seed.sql`](server/seed.sql)
- **Protocols:** PostgreSQL wire protocol (default port 5432 / Docker port 5434).
- **Reader note:** Geographic distance calculations in meters run directly on `geography(Point, 4326)` columns backed by a GIST spatial index (`idx_places_geom`) using `ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography`.

---

### Request walkthrough

Here is the concrete trace of a user entering *"pick up asthma inhaler before dinner"* and subsequently opening the smart bundle view:

```
[Client: Web / Mobile]
       │
       │ 1. POST /api/tasks { text: "pick up asthma inhaler before dinner", priority: "medium" }
       ▼
[server/src/middleware/auth.js]
       │ 2. Dual-auth: verifies HS256 JWT (mobile or guest) -> or Clerk session. Sets req.auth = { userId }.
       ▼
[server/src/routes/tasks.js -> server/src/services/ml.js]
       │
       │ 3. Category omitted -> fires parallel internal-key requests:
       ├───► POST :5001/predict { text }  ──► [ml/app.py]
       │                                         Vectorize -> LogisticRegression -> returns "pharmacy" (conf >= 0.60).
       │                                         [Fallback: if conf < 0.60, cosine similarity centroid check runs].
       │                                         [Fallback: if models missing, /predict returns 503 and
       │                                          gateway uses keyword fallback / "general"].
       │
       └───► POST :5001/urgency { text }  ──► [ml/app.py]
                                                 Regex tier match: "inhaler" triggers Tier 2 (+0.30 score).
                                                 [created_at is not passed by gateway; time decay is bypassed].
       │
       │ 4. INSERT INTO smart_tasks (user_id, raw_text, category, priority, status, radius_meters, urgency_score)
       │    VALUES ($1, $2, 'pharmacy', 'medium', 'pending', 1000, 0.30).
       ▼
[Later: User opens bundle view]
       │
       │ 5. GET /api/smart-bundle?lat=25.4322&lng=81.7707&radius=2000
       ▼
[server/src/routes/bundles.js]
       │ 6. Loads pending tasks for user -> grouped into category 'pharmacy'.
       │ 7. Loads store habit history from user_habits.
       │ 8. Global 8s deadline starts: const overpassCtrl = new AbortController().
       │    Fires Overpass query for pharmacies within 2000m.
       │    [Fallback: on Overpass timeout or failure, queries local PostGIS places table via ST_DWithin].
       │ 9. Ranks candidate stores via min(1.0, visits * 0.15 + max(0, rating - 3) * 0.2).
       │10. If >= 2 stops with stores, calls OSRM /trip with 10s timeout.
       │    [Fallback: on OSRM timeout or non-200, returns Haversine straight-line route with osrm_used: false].
       │    [Single stop: returns direct distance estimate without calling external router].
       │    [Zero stores found across all categories: returns route: null].
       │11. Assembles explainability array (distance, priority, urgency, router status) and returns JSON.
```

---

### Tech stack

Dependencies read directly from `server/package.json`, `ml/requirements.txt`, `web/package.json`, and `mobile/package.json`:

| Technology | Version | What it does here | Tradeoff |
|---|---|---|---|
| **express** | `^5.2.1` | HTTP web framework and REST API routing gateway in `server/` | Express 5 has async error handling, while older middleware ecosystems target Express 4 |
| **pg** | `^8.18.0` | PostgreSQL client with a single shared pool (`statement_timeout: 10000`) | Raw SQL queries with no ORM abstraction |
| **node-pg-migrate** | `^8.0.4` | Idempotent PostgreSQL schema migrations in `server/db/migrations/` | Requires running `npm run migrate:up` explicitly before first boot |
| **zod** | `^4.6.7` | Validates boot environment variables (`src/config/env.js`) and all route payloads | Strict schema errors reject malformed inputs with 400 |
| **helmet** / **express-rate-limit** | `^9.0.0` / `^8.7.6` | Security headers and IP/email/user rate limiting | In-memory rate-limit store is per-process (single-instance) |
| **pino** | `^10.4.0` | Structured JSON logging with secret, coordinate, and task-text redaction | Log aggregation requires JSON log parsing |
| **@clerk/clerk-sdk-node** | `^4.13.23` | Authenticates Clerk session tokens from the web dashboard in `server/src/middleware/auth.js` | Legacy SDK (EOL Jan 2025; migration to `@clerk/express` pending) |
| **jsonwebtoken** | `^9.0.3` | Signs and verifies HS256 tokens (`iss`/`aud` validated) for mobile & guest clients | Stateless access tokens cannot be revoked before expiry until refresh tokens land |
| **bcryptjs** | `^3.0.3` | Hashes and compares mobile user passwords in `server/src/routes/auth.js` | Pure JavaScript implementation is portable but slower under CPU load than native bindings |
| **cors** | `^2.8.6` | Exact-origin CORS allowlist (`CORS_ORIGINS` required in production) | Requires `CORS_ORIGINS` configuration before production startup |
| **dotenv** | `^17.2.3` | Loads `.env` variables before `src/config/env.js` Zod validation | Local `.env` files remain optional when host injects env vars |
| **fastapi** | `0.135.2` | ASGI web framework serving `/predict`, `/urgency`, `/health`, and `/feedback` | Synchronous CPU-bound ML model inference in async handlers can block the Python event loop under high concurrent traffic |
| **uvicorn** | `0.42.0` | ASGI application server hosting the FastAPI service on port 5001 | Runs as a single process in development mode; lacks process supervision or automatic worker restart |
| **scikit-learn** | `1.8.0` | Computes TF-IDF features and runs Logistic Regression classification | Model serialization via `joblib` binds pickled artifacts to specific scikit-learn and Python versions |
| **pandas** | `3.0.1` | Ingests CSV training and feedback data during training in `ml/train.py` | Substantial memory footprint and slow import times for simple tabular file reads |
| **pydantic** | `2.12.5` | Validates inbound JSON payloads on FastAPI endpoints | Schema validation adds parsing overhead to microsecond-level prediction calls |
| **nltk** | `3.9.3` | Stopword list filtering during text preprocessing in `ml/preprocessing.py` | Requires pre-downloaded corpora; runtime corpus downloads fail in offline or air-gapped environments |
| **joblib** | `1.5.3` | Serializes and loads trained classifier, vectorizer, and prototype matrices | Loading untrusted pickle files is an arbitrary code execution risk |
| **react** / **react-dom** | `^18.2.0` (web) | UI component runtime for the web dashboard | React 18 concurrent features remain largely unused in this codebase |
| **react-scripts** | `5.0.1` | Create React App build and bundling tooling in `web/` | Create React App is deprecated, slow to build, and unmaintained by the React team |
| **leaflet** / **react-leaflet** | `^1.9.4` / `^4.2.1` | Renders interactive maps, store markers, and polyline routes on web | Uses DOM-based Leaflet instead of modern WebGL vector tiles; rendering degrades with dense marker sets |
| **@clerk/clerk-react** | `^5.61.4` | User sign-in, session provider, and authentication hooks on web | Heavy client bundle size and vendor lock-in; web dashboard cannot operate without Clerk availability |
| **axios** | `^1.6.0` | HTTP client for web frontend API communication | Redundant with native `window.fetch`, adding unnecessary client bundle weight |
| **react-router-dom** | `^6.20.0` | Client-side routing across dashboard views | Extra routing complexity for an application structured largely as a single-page dashboard |
| **recharts** | `^2.10.0` | SVG charting library for the analytics view in `web/src/components/Analytics.jsx` | Heavy D3/SVG dependencies that noticeably increase the vendor bundle size |
| **expo** | `~54.0.33` | Development framework and tooling for the React Native mobile app | Expo Go sandbox blocks custom native code and background services, forcing foreground stubs |
| **react** / **react-native** | `19.1.0` / `0.81.5` | React Native runtime powering mobile components | React 19 / RN 0.81 New Architecture compatibility issues across older third-party React Native packages |
| **expo-router** | `~6.0.23` | File-based navigation structure in `mobile/app/` | Enforces rigid filesystem conventions and nested layout contexts |
| **react-native-webview** | `13.15.0` | Embedded browser view for rendering Leaflet map HTML inside mobile | Used as a workaround to avoid native map configuration; incurs high memory overhead, sluggish touch gestures, and WebView startup lag |
| **expo-location** | `~19.0.8` | Device GPS coordinate querying in `mobile/app/index.tsx` | Only provides foreground location fixes; true background tracking requires an Expo Dev Build with `expo-task-manager` |
| **expo-notifications** | `~0.32.16` | Push and local notification manager | Completely stubbed out in code (`Notifications = null`) due to runtime incompatibilities inside Expo Go |
| **expo-secure-store** | `~15.0.8` | Encrypted key-value storage for mobile JWTs, user metadata, and guest tokens | Native keystore/Keychain unavailable on plain web targets |

---

### Repository layout

```
Geomind/
├── .agents/                 Agent skill configurations and IDE workflow rules
├── docs/                    Performance benchmarks and architecture plans
│   └── perf/                Query EXPLAIN plans before and after spatial indexing
├── ml/                      FastAPI NLP microservice for categorization and urgency
│   ├── data/                Training datasets and offline feedback CSV
│   ├── models/              Serialized TF-IDF vectorizer, logistic regression pickles, and fingerprint metadata
│   └── tests/               Pytest internal-key auth and preprocessing skew tests
├── mobile/                  Expo React Native mobile application
│   ├── app/                 File-based router screens (home, tasks, auth)
│   └── services/            Gateway API, routing, and Overpass network client helpers
├── server/                  Express API server and PostGIS orchestration gateway
│   ├── db/migrations/       Idempotent node-pg-migrate PostgreSQL + PostGIS migrations
│   └── src/
│       ├── config/          Zod env validation and Pino logger
│       ├── db/              Shared PostgreSQL connection pool
│       ├── middleware/      Dual-auth, Zod validation, rate limiting, and error handling
│       ├── routes/          Auth, tasks, location, nearby, health, feedback, bundle, and route endpoints
│       └── services/        ML client, batched trigger engine, Overpass, and OSRM helpers
│   └── test/                Node test runner unit, characterization, security, and PostGIS integration tests
└── web/                     React web dashboard (Create React App)
    ├── public/              Static HTML index and application assets
    └── src/                 React UI components, services, and Leaflet styles
```

---

## Known limitations

Listed plainly because they determine whether this is useful to you.

**No background operation.** Location tracking is a foreground `setInterval` polling every 2 minutes, and push/local notifications are stubbed out (`Notifications = null`) due to native module incompatibility in Expo Go SDK 54. The app only checks proximity while open and on screen. Making this work requires an Expo Dev Client with `expo-task-manager` and `expo-location` registering OS-level geofences — a known, scoped piece of work that has not been done.

**In practice this means GeoMind currently works as a trip planner, not a proactive reminder system.** Open it, see your batched errands, get a route.

**Store opening hours are ignored.** Raw OSM `opening_hours` strings are passed through and displayed, but nothing parses or filters on them. The router will happily send you to a closed pharmacy.

**Urgency time-decay is inert.** The scorer implements an age-based boost (+0.10 at 3 days, +0.20 at 7), but the server never passes `created_at`, and urgency is computed once at task creation when age is always zero. The code path exists and is unreachable.

**Feedback never retrains anything (and ML container storage is ephemeral).** Client corrections route through the gateway (`POST /api/feedback`) and append to `ml/data/feedback_data.csv`. `train.py` can ingest that file, but retraining is strictly a manual offline step (no scheduler, worker, or endpoint ever triggers it). In container deployments, the ML container's filesystem is ephemeral, so anything written to `ml/data/feedback_data.csv` is lost on restart.

**Guest sessions expire without refresh rotation yet.** Registered mobile tokens (`1h` default) and guest tokens (`7d` default) do not yet have a refresh-token flow; when a guest token expires on mobile, the client surfaces an explicit "Session Expired" prompt rather than auto-calling `POST /auth/guest` (which would create a new `guest_<uuid>` and orphan existing tasks).

**`/health` is partially honest (while `/healthz` is pure liveness).** `GET /healthz` checks process liveness with no dependencies; `GET /health` genuinely probes Postgres and the ML service, while OSRM and Overpass status are read from environment configuration.

**External services are demo infrastructure.** Public Overpass endpoints and the OSRM demo server are community resources with usage limits that forbid production or commercial traffic. Any real deployment needs self-hosted OSRM (Docker + a regional `.osm.pbf` extract) and either a self-hosted Overpass instance or a commercial POI provider.

**Test coverage is focused on backend and ML suites.** Server unit, characterization, security, and PostGIS integration tests (`REQUIRE_DB_TESTS=1` in CI) plus ML `pytest` tests run automatically in CI; `web/` and `mobile/` rely on `npm run build` and `tsc --noEmit` without dedicated UI component test suites yet.

**ML endpoints require `X-Internal-Key` via the gateway.** Direct browser/mobile calls to port 5001 were replaced with authenticated gateway routes (`POST /api/predict`, `POST /api/feedback`), and `/health` reports `"degraded"` when model artifacts or preprocessing metadata fail to load.

**`GET /api/smart-bundle` returns `route: null` when zero stores are found across all categories.** This is intended behaviour — there is no route to return — not the OSRM failure case, which always falls back to straight-line distance.

**Legacy `@clerk/clerk-sdk-node` v4 dependency.** Web session verification still uses `@clerk/clerk-sdk-node` v4 (EOL January 2025) until migrated to `@clerk/express`.

---

## Running it

### Prerequisites
Node 18+ · Python 3.9+ · PostgreSQL with PostGIS

### Database

```bash
createdb geomind
cd server && DATABASE_URL=postgresql://user:pass@localhost:5432/geomind npm run migrate:up
psql -d geomind -f server/seed.sql
```

On an **existing** database that already has tables from `seed.sql`, `001_phase1_smart_errand.sql`, or earlier builds, run the same command:

```bash
cd server && DATABASE_URL=postgresql://user:pass@localhost:5432/geomind npm run migrate:up
```

Every baseline migration in `server/db/migrations/` uses idempotent `IF NOT EXISTS` / `DO $$` guards, so `npm run migrate:up` safely brings existing databases under `node-pg-migrate` tracking without failing or altering column types.

> **Warning:** **Never run `npm run migrate:down` on a database with data** — the down migrations drop tables and indexes (`smart_tasks`, `places`, `user_habits`, `trigger_events`, `mobile_users`) and will destroy data.

### Backend

```bash
cd server
npm install
npm start
```

> **Note on environment configuration:** Copy `server/.env.example` to `server/.env` and fill in values for your environment:
>
> | Variable | Description |
> |---|---|
> | `PORT` | HTTP port for Express gateway (defaults to `3000`) |
> | `DATABASE_URL` | PostgreSQL connection string |
> | `JWT_SECRET` | Secret key used to sign and verify mobile and guest JWTs (minimum 32 characters in production) |
> | `JWT_ACCESS_TTL` | Expiry duration for mobile access JWTs (defaults to `1h`) |
> | `JWT_GUEST_TTL` | Expiry duration for guest session JWTs (defaults to `7d`) |
> | `CLERK_SECRET_KEY` | Secret key for verifying web dashboard Clerk sessions |
> | `ML_SERVICE_URL` | URL to the FastAPI microservice (defaults to `http://localhost:5001`) |
> | `ML_INTERNAL_KEY` | Shared internal secret sent via `X-Internal-Key` when calling the ML service |
> | `OSRM_BASE_URL` | Base URL for OSRM driving service (defaults to public demo server) |
> | `OSRM_TRIP_BASE` | Base URL for OSRM `/trip` TSP endpoint (defaults to public demo server) |
> | `CORS_ORIGINS` | Comma-separated exact allowed origins (required in production) |
> | `ALLOW_LEGACY_GUEST_ID` | Set to `true` only to temporarily accept legacy `X-Guest-ID` headers (`false` by default) |
> | `LOG_LEVEL` | Pino log level (defaults to `info`) |
> | `TRUST_PROXY` | Express `trust proxy` setting (`false`, `true`, or hop count) |

### ML service

```bash
cd ml
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python3 train.py          # writes classifier.pkl, vectorizer.pkl, prototypes.pkl
python3 app.py
```

Model binaries are not committed; `train.py` regenerates them in a few seconds.

### Web dashboard

```bash
cd web && npm install && npm start
```

### Mobile client

```bash
cd mobile && npm install && npx expo start
```

### Deploying (Containers)

`server/Dockerfile` and `ml/Dockerfile` are unbuilt container definitions designed to run as non-root users (`node` and `appuser`) with no secrets baked in. Supply runtime environment variables from the host platform:

- **`server` image (`server/Dockerfile`, port `3000`)**: requires `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET` (>= 32 chars), `ML_SERVICE_URL`, `ML_INTERNAL_KEY`, and `CORS_ORIGINS` (plus optional `JWT_ACCESS_TTL`, `JWT_GUEST_TTL`, `CLERK_SECRET_KEY`, `OSRM_BASE_URL`, `OSRM_TRIP_BASE`, `ALLOW_LEGACY_GUEST_ID`, `LOG_LEVEL`, `TRUST_PROXY`).
- **`ml` image (`ml/Dockerfile`, port `5001`)**: trains models during image build under `GEOMIND_ENV=production` with baked-in NLTK corpora; requires `ML_INTERNAL_KEY` at runtime. Because the container filesystem is ephemeral, feedback appended to `ml/data/feedback_data.csv` does not persist across restarts.

---

## API

### `GET /api/smart-bundle`

Params: `lat`, `lng`, `radius` (default 2000)

```json
{
  "bundles": [{
    "category": "grocery",
    "best_store": {
      "name": "D-Mart Civil Lines",
      "lat": 25.4540, "lng": 81.8340,
      "distance_m": 180,
      "preference_score": 0.95,
      "source": "local_postgis"
    },
    "tasks": [{
      "id": 12,
      "text": "buy organic milk",
      "priority": "high",
      "urgency_score": "0.78",
      "urgency_reason": "urgently, running out"
    }],
    "task_count": 1,
    "avg_urgency": 0.78,
    "explainability": [
      "D-Mart Civil Lines is close (180m away)",
      "Urgency: High (78%)",
      "Frequently visited store from completion history"
    ]
  }],
  "route": {
    "ordered_stops": [{ "name": "D-Mart Civil Lines", "lat": 25.4540, "lng": 81.8340 }],
    "geometry": [[25.4322, 81.7707], [25.4540, 81.8340]],
    "total_distance_m": 180,
    "total_time_min": 2,
    "osrm_used": true
  }
}
```

`osrm_used: false` means the straight-line fallback produced the route; the explainability array says so too.

### `GET /healthz` and `GET /health`

- `GET /healthz`: Dependency-free liveness probe returning `200 { status: "ok", timestamp }`.
- `GET /health`: Readiness probe reporting database and ML service health from live probes; OSRM and Overpass status reflect configuration only.

---

## Schema

```sql
CREATE TABLE smart_tasks (
  id               SERIAL PRIMARY KEY,
  user_id          TEXT NOT NULL,
  raw_text         TEXT NOT NULL,
  category         VARCHAR(50),
  priority         VARCHAR(10) DEFAULT 'medium',
  status           VARCHAR(20) DEFAULT 'pending',
  radius_meters    INT DEFAULT 1000,
  urgency_score    FLOAT DEFAULT 0.5,
  urgency_reason   TEXT,
  triggered_at     TIMESTAMP,
  created_at       TIMESTAMP DEFAULT NOW(),
  cooldown_minutes INT DEFAULT 30
);

CREATE TABLE places (
  id          SERIAL PRIMARY KEY,
  user_id     TEXT,
  name        TEXT,
  category    VARCHAR(50),
  price_level INT,
  rating      FLOAT,
  geom        geography(Point, 4326)   -- geography, not geometry: see indexing note above
);

CREATE INDEX idx_places_geom ON places USING GIST (geom);

CREATE TABLE user_habits (
  id           SERIAL PRIMARY KEY,
  user_id      TEXT NOT NULL,
  task_id      INT,
  category     VARCHAR(50),
  item_text    TEXT,
  store_name   TEXT,
  rating       INT,
  completed_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE trigger_events (
  id            SERIAL PRIMARY KEY,
  user_id       TEXT NOT NULL,
  task_id       INT REFERENCES smart_tasks(id) ON DELETE CASCADE,
  category      VARCHAR(50),
  place_name    TEXT,
  distance_m    INT,
  radius_meters INT,
  priority      VARCHAR(10),
  urgency_score FLOAT,
  reason        JSONB DEFAULT '[]'::jsonb,
  triggered_at  TIMESTAMPTZ DEFAULT NOW()
);
```

> **Migrations note:** All schema tables and indexes (including `trigger_events`, `mobile_users`, and the `user_habits` store/rating columns) are managed by idempotent `node-pg-migrate` migrations in `server/db/migrations/`, with zero runtime DDL on server startup.

---

## Roadmap

In rough priority order:

1. Background geofencing via Expo Dev Client — restores the proactive reminder premise
2. Opening-hours parsing and filtering
3. Self-hosted OSRM and POI source
4. Refresh token rotation for mobile and guest sessions (and migrating off `@clerk/clerk-sdk-node` v4)
5. Wire `created_at` through to the urgency scorer so time-decay activates
6. Calendar integration — surface errands that fit a gap in the day
7. Import from existing task apps (Todoist, Google Tasks, Reminders) to remove the cold-start problem
