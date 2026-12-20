# IncidentHub

[![CI](https://github.com/HarshalAndhale9657/incidenthub/actions/workflows/ci.yml/badge.svg)](https://github.com/HarshalAndhale9657/incidenthub/actions/workflows/ci.yml)

**Self-hosted incident & alert management for small engineering teams** - built with the MERN stack.

IncidentHub receives alerts from monitoring tools (Prometheus Alertmanager, Grafana, or any script via a simple webhook), **groups duplicate alerts into a single incident**, assigns it to whoever is **on call**, **escalates** it if nobody responds, posts updates to **Slack / Discord**, and gives the team a shared **timeline**, **post-mortems** and **MTTA / MTTR metrics**.

![Dashboard](docs/screenshots/01-dashboard.png)

---

## Why I built this

When a production system breaks, monitoring tools do not send *one* alert - they send hundreds. A single bad deploy can fire the same "5xx rate high" alert every 30 seconds from every pod. Teams without a proper incident tool end up with:

- **Alert fatigue** - a flooded Slack channel where the important alert is buried.
- **No ownership** - everyone assumes someone else is looking at it.
- **Silent failures** - the on-call engineer is asleep and nothing escalates.
- **No learning** - nobody records what happened, so it happens again.

Paid tools solve this, but they are expensive for small teams and students. IncidentHub is a small, self-hostable tool that covers the core incident-response loop: **alert â†’ deduplicate â†’ assign â†’ acknowledge â†’ resolve â†’ learn**.

In the included simulation, **20 raw alerts become 3 incidents (85% less noise)**. On the seeded 30-day dataset, about 980 alerts collapse into ~50 incidents.

---

## Features

| Area | What it does |
|---|---|
| **Alert ingestion** | `POST /api/ingest` authenticated by a per-service API key. Accepts single events, batches of up to 100, and **native Prometheus Alertmanager / Grafana webhook payloads**, including `resolved` notifications. |
| **Deduplication** | Alerts with the same fingerprint (title + source, or an explicit `dedupKey`) attach to the existing open incident instead of creating new ones. Safe under concurrency - 15 simultaneous duplicate alerts still create exactly one incident (tested). |
| **Severity handling** | Maps monitoring vocabularies (`warning`, `error`, `P1`, `sev2`, `info`â€¦) to critical/high/medium/low. A duplicate with higher severity **raises** the incident severity; it never silently lowers it. |
| **Auto-resolve** | When monitoring reports recovery (`action: "resolve"` or Alertmanager `status: resolved`), the matching incident is resolved automatically. |
| **Incident workflow** | `triggered â†’ acknowledged â†’ resolved` (+ reopen) with server-enforced transitions. Two responders clicking "Acknowledge" at the same moment cannot both win (atomic conditional updates). |
| **On-call rotation** | Ordered rotation per service with configurable shift length; new incidents are auto-assigned to the current on-call. |
| **Escalation** | If an incident is not acknowledged within the service's timeout, a background job reassigns it to the next person in the rotation and re-notifies (up to 3 levels). |
| **Notifications** | Slack incoming webhooks, Discord webhooks, or generic JSON on trigger / escalate / resolve, with a "send test" button. Failed deliveries are recorded on the incident timeline. |
| **Timeline & notes** | Every action (alert, ack, assignment, escalation, severity change, note) is recorded with who did it and when. |
| **Post-mortems** | Summary, root cause, resolution and trackable action items on resolved incidents. |
| **Dashboard** | Open incidents by severity, **MTTA**, **MTTR**, noise reduction %, incidents per day, noisiest services - calculated with MongoDB aggregation pipelines, timezone-aware. |
| **Team & access** | JWT auth; first user becomes admin; admins add members (self sign-up is off by default), manage roles, rotate keys, delete services. |
| **Security** | bcrypt password hashing, API keys stored only as SHA-256 hashes (shown once), Helmet headers, rate limiting on login and ingestion, regex-escaped search, strict input validation with Zod. |

---

## Tech stack

- **MongoDB** + **Mongoose 9** - data storage, unique partial index for deduplication, aggregation pipelines for metrics
- **Express 5** + **Node.js 22** - REST API, background escalation job
- **React 18** + **React Router 7** + **Vite** - single-page frontend (no UI library; plain CSS)
- **Zod** - request validation Â· **jsonwebtoken** + **bcryptjs** - auth Â· **helmet**, **express-rate-limit** - hardening
- **node:test** + **Supertest** + **expect** - API/integration tests Â· **GitHub Actions** - CI

---

## Architecture

```
 Monitoring tools                      IncidentHub API (Express)                       MongoDB
 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€                      â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€                       â”€â”€â”€â”€â”€â”€â”€
 Alertmanager â”€â”                       â”Œâ”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”
 Grafana â”€â”€â”€â”€â”€â”€â”¼â”€ POST /api/ingest â”€â”€â–¶ â”‚ requireApiKey (hash lookup)  â”‚
 curl/scripts â”€â”˜   X-API-Key           â”‚ normalizePayload (3 formats) â”‚
                                       â”‚ triggerAlert: atomic upsert  â”‚â”€â”€â–¶ incidents (unique openKey)
                                       â”‚   on openKey = svc:fingerprintâ”‚â”€â”€â–¶ events (timeline)
                                       â”‚ resolveAlert: auto-resolve   â”‚
                                       â””â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”¬â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”˜
                                                      â”‚ notify (async)
                                                      â–¼
                                              Slack / Discord / webhook

 React SPA â”€â”€ JWT â”€â”€â–¶ /api/incidents, /api/services, /api/users, /api/stats
 Escalation job (every 60s) â”€â”€â–¶ finds overdue triggered incidents â”€â”€â–¶ reassign + notify
```

### How deduplication works (the core idea)

1. Each alert gets a **fingerprint**: `dedupKey` if provided, otherwise `sha1(lowercase(title) | lowercase(source))`.
2. While an incident is open it carries `openKey = "<serviceId>:<fingerprint>"`. A **unique partial index** on `openKey` guarantees that at most one open incident exists per fingerprint.
3. Ingestion does one atomic `findOneAndUpdate({ openKey }, â€¦, { upsert: true })`: it either creates the incident (`$setOnInsert`) or increments `alertCount` and appends to `recentAlerts` (capped at 20).
4. If two identical alerts race, the loser hits the unique index (`E11000`), retries, and finds the incident the winner created.
5. Resolving an incident **unsets** `openKey`, so the next occurrence of the same alert opens a fresh incident.

### Project structure

```
incidenthub/
â”œâ”€â”€ server/
â”‚   â”œâ”€â”€ src/
â”‚   â”‚   â”œâ”€â”€ config/        env + db connection (JSON sanitising plugin)
â”‚   â”‚   â”œâ”€â”€ models/        User, Service, Incident, Event (timeline), Counter
â”‚   â”‚   â”œâ”€â”€ middleware/    auth (JWT + API key), validate (Zod), errors, rate limits
â”‚   â”‚   â”œâ”€â”€ services/      ingest (dedup), incidentActions (state machine), oncall, notifier, timeline
â”‚   â”‚   â”œâ”€â”€ jobs/          escalation job
â”‚   â”‚   â”œâ”€â”€ routes/        auth, users, services, incidents, stats, ingest
â”‚   â”‚   â”œâ”€â”€ app.js         Express app (also serves the built client in production)
â”‚   â”‚   â””â”€â”€ server.js      bootstrap + graceful shutdown
â”‚   â”œâ”€â”€ scripts/           seed.js (demo data), simulate.js (outage simulator)
â”‚   â””â”€â”€ tests/             38 integration/unit tests
â”œâ”€â”€ client/src/
â”‚   â”œâ”€â”€ pages/             Dashboard, Incidents, IncidentDetail, Services, ServiceDetail, Team, Login
â”‚   â”œâ”€â”€ components/        Layout, shared UI
â”‚   â”œâ”€â”€ hooks/useApi.js    data loading + polling (ignores stale responses)
â”‚   â””â”€â”€ api.js, auth.jsx   fetch wrapper, auth context
â”œâ”€â”€ Dockerfile, docker-compose.yml, .github/workflows/ci.yml
```

---

## Getting started

### Prerequisites
- Node.js **20+** (tested on 22)
- MongoDB **6+** running locally (or a MongoDB Atlas connection string)

### 1. Install
```bash
git clone https://github.com/HarshalAndhale9657/incidenthub.git
cd incidenthub
npm install
```

### 2. Configure
```bash
cp server/.env.example server/.env
# edit server/.env - at minimum set JWT_SECRET (and MONGO_URI if not local)
```

### 3. Load demo data (optional but recommended)
```bash
npm run seed            # 4 users, 4 services, ~30 days of incident history
```
It prints the login (`admin@incidenthub.dev` / `password123`) and each service's API key.
Skip this step to start empty - the first account you register becomes the admin.

### 4. Run
```bash
npm run dev             # API on http://localhost:5000, UI on http://localhost:5173
```

### 5. Simulate an outage
In another terminal, using a key printed by the seed (or from *Services â†’ New service*):
```bash
npm run simulate -- --key ih_xxxxxxxx
```
Watch the dashboard: 20 alerts arrive, 3 incidents are created, severities escalate, and two incidents auto-resolve when the simulator reports recovery.

### Production build (single process)
```bash
npm run build           # builds the React app into client/dist
NODE_ENV=production npm start   # Express serves the API and the UI on PORT (default 5000)
```

### Docker
```bash
JWT_SECRET=$(openssl rand -hex 32) docker compose up -d --build
# open http://localhost:5000
```

---

## Sending alerts

**curl / any script**
```bash
curl -X POST http://localhost:5000/api/ingest \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"title":"High error rate on /checkout","severity":"critical","source":"checkout-1"}'

# recovery
curl -X POST http://localhost:5000/api/ingest \
  -H "X-API-Key: $KEY" -H "Content-Type: application/json" \
  -d '{"action":"resolve","title":"High error rate on /checkout","source":"checkout-1"}'
```

Event fields: `title` (required to trigger), `severity`, `source`, `dedupKey`, `description`, `details` (object), `action` (`trigger` | `resolve`). Send `{ "events": [ â€¦ ] }` for batches.

**Prometheus Alertmanager** (`alertmanager.yml`)
```yaml
receivers:
  - name: incidenthub
    webhook_configs:
      - url: https://your-host/api/ingest
        send_resolved: true
        http_config:
          authorization:
            type: Bearer
            credentials: <SERVICE_API_KEY>
```

**Grafana** - add a *Webhook* contact point pointing to `/api/ingest` with header `Authorization: Bearer <SERVICE_API_KEY>`.

The service settings page shows these snippets with the correct URL and a copy button.

---

## API reference

All routes except `/api/auth/*`, `/api/health` and `/api/ingest` require `Authorization: Bearer <JWT>`.

| Method | Route | Description |
|---|---|---|
| GET | `/api/health` | Liveness + DB status |
| GET | `/api/auth/setup-status` | Whether this is a fresh install / sign-up is open |
| POST | `/api/auth/register` | Register (first user becomes admin) |
| POST | `/api/auth/login` | Login â†’ `{ token, user }` |
| GET | `/api/auth/me` | Current user |
| GET / POST | `/api/users` | List team / add member *(admin)* |
| PATCH / DELETE | `/api/users/:id` | Change role / remove member *(admin)* |
| GET / POST | `/api/services` | List services (with current on-call, open count) / create (returns API key once) |
| GET / PATCH / DELETE | `/api/services/:id` | Read / update settings / delete *(admin)* |
| POST | `/api/services/:id/rotate-key` | Issue a new API key *(admin)* |
| POST | `/api/services/:id/test-notification` | Send a test chat notification |
| POST | `/api/ingest` | **Alert intake** (API key auth) â†’ `202` with created / deduplicated / resolved counts |
| GET | `/api/incidents` | Filter by `status` (`open` or csv), `severity`, `service`, `assignee` (`me`/`none`/id), `q` (title or `#number`), `page`, `limit` |
| GET / PATCH | `/api/incidents/:id` | Detail + timeline / change assignee or severity |
| POST | `/api/incidents/:id/acknowledge` \| `resolve` \| `reopen` | State transitions (409 if not allowed) |
| POST | `/api/incidents/:id/notes` | Add a timeline note |
| PUT | `/api/incidents/:id/postmortem` | Write/update post-mortem (resolved incidents only) |
| GET | `/api/stats?days=30&tz=Asia/Kolkata` | Dashboard metrics |

Errors always have the shape `{ "error": "message", "details": [{ "path", "message" }] }` with proper status codes (400 validation, 401, 403, 404, 409 conflict/invalid transition, 413, 429 rate limit, 502 webhook test failure).

---

## Testing

```bash
npm test
```
Uses `MONGO_URI_TEST` if set, otherwise a MongoDB on `localhost:27017`, otherwise an in-memory MongoDB. Every test file uses its own throwaway database. **38 tests** cover:

- **Ingestion:** API key auth, payload validation, deduplication rules, case-insensitive fingerprints, `dedupKey`, **15 concurrent duplicate alerts â†’ 1 incident**, severity raise-only, auto-resolve, re-trigger after resolve, batches with per-item error paths, Alertmanager firing/resolved
- **Incident workflow:** ack â†’ resolve, invalid transitions (409), **simultaneous acknowledgements (only one wins)**, reopen and its conflict case, assign/severity/notes, post-mortem rules, list filters + search + pagination, bad/unknown ids
- **Platform:** first-user-admin + closed sign-up, validation messages, login doesn't leak which emails exist, member vs admin permissions, API keys never returned/stored in plain text, key rotation, on-call rotation maths, **escalation job** (reassigns to next responder, stops at max level, never escalates acknowledged incidents), **MTTA/MTTR/noise-reduction aggregation**

Beyond automated tests, every main UI workflow was checked end-to-end in a real browser (login errors, acknowledge, notes, resolve, post-mortem, service creation with one-time key, team management, filters), and Slack-style webhooks were verified against a local capture server.

CI (`.github/workflows/ci.yml`) runs the test suite against a MongoDB service container and builds the client on every push.

---

## Known limitations

- **Notifications** are chat webhooks only - no SMS / phone calls / email.
- **The escalation job runs in-process.** With multiple API instances each would run it; conditional updates prevent double-escalation, but a production deployment should run one worker (or use a distributed lock).
- **Real-time updates use polling** (every 15-30s) rather than WebSockets.
- **One workspace per deployment** - no multi-tenant organisations.
- Rotation supports one layer (ordered list + fixed shift length); no overrides/holidays or per-timezone schedules.
- The JWT is stored in `localStorage` for simplicity; an httpOnly cookie would be more robust against XSS.
- Deduplication is exact-match on fingerprint; it does not do fuzzy/ML grouping of *related* alerts (e.g. DB + API alerts from the same root cause).
- The Docker setup is provided but was not verified locally (Docker daemon unavailable on the development machine); the plain Node setup is fully tested.

---

## AI development experience - Code0

<!-- TODO (Harshal): fill this section with your REAL Code0 usage before submitting. Delete this comment. -->

I used the **Code0 (CodeZero) VS Code extension** during development. For each task below: what I asked Code0, how it helped, what I verified myself, and the outcome.

| # | Task | How Code0 helped | What I verified independently | Outcome |
|---|---|---|---|---|
| 1 | _e.g. Understanding the codebase / planning (Plans & Tasks mode)_ | | | |
| 2 | _e.g. Reviewing the deduplication logic for race conditions_ | | | |
| 3 | _e.g. Bug Hunter on a failing test / bug_ | | | |
| 4 | _e.g. Test Writer for an edge case_ | | | |
| 5 | _e.g. Security Reviewer on API-key handling_ | | | |

---

## Screenshots

| | |
|---|---|
| ![Incidents](docs/screenshots/02-incidents.png) **Incident list with filters** | ![Incident detail](docs/screenshots/03-incident-detail.png) **Incident detail - timeline, assignment, raw alerts** |
| ![Post-mortem](docs/screenshots/04-postmortem.png) **Resolved incident with post-mortem** | ![Service settings](docs/screenshots/06-service-settings.png) **Service settings - on-call rotation, escalation, notifications, integration snippets** |
| ![Services](docs/screenshots/05-services.png) **Services overview** | ![Team](docs/screenshots/07-team.png) **Team management** |
| ![Login](docs/screenshots/08-login.png) **Sign in** | ![Mobile](docs/screenshots/09-mobile-dashboard.png) **Responsive layout** |
