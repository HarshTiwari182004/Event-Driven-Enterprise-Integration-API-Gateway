# PulseGate — Event-Driven Enterprise Integration & API Gateway

A Node.js + ES2024+ JavaScript middleware service and React monitoring portal that ingests webhooks, validates runtime schemas (Ajv + Zod), dynamically transforms JSON payloads, routes messages between microservices, and executes automatic exponential-backoff retries with a Dead-Letter Queue (DLQ).

## Key Features

- **Message Queue & Retry Engine**:
  - Supports **Redis + BullMQ** (`QUEUE_DRIVER=bullmq`) and an automatic in-process BullMQ-semantics fallback (`QUEUE_DRIVER=auto` / `memory`) when Redis is not running locally.
  - Configurable **exponential backoff** (`baseDelayMs`, `backoffFactor`, `maxDelayMs`, `maxAttempts`, `jitter`).
  - **Idempotency key deduplication** (`X-Idempotency-Key` or custom route header) stored in Redis or memory TTL ledger.
  - **Dead-Letter Queue (DLQ)** dashboard with attempt history inspection, editable JSON payload override, single/bulk replay, and manual resolution.
- **Schema Validation & Dynamic JSON Mapping**:
  - Strict runtime JSON Schema validation via **Ajv** (`ajv-formats`) + route/API validation via **Zod**.
  - Declarative JSON-to-JSON mapping engine supporting nested templates, `$from`, `$transform` (`lower`, `upper`, `trim`, `centsToDollars`, `sha256`, `isoDate`, `number`, `boolean`), `$map`, `$concat`, `$coalesce`, `$if`, and rule arrays.
  - Live **Mapping & Schema Studio** in the React monitoring portal.
- **Observability & Security**:
  - Structured JSON logging (**Pino**) with end-to-end **`X-Correlation-ID`** propagation and real-time **SSE** streaming.
  - Sliding-window **rate limiting** (`X-RateLimit-*`, `Retry-After`, HTTP `429`).
  - **HMAC-SHA256** webhook signature verification (`X-Hub-Signature-256`, `X-Webhook-Timestamp`) using constant-time `crypto.timingSafeEqual` on raw bodies.
  - **JWT Role-Based Access Control (RBAC)** with `admin`, `operator`, and `viewer` roles.

## Quick Start

```bash
# 1. Install dependencies
npm install
npm --prefix web install

# 2. (Optional) Start Redis for BullMQ persistence
docker compose up -d

# 3. Build the React monitoring portal
npm run build:ui

# 4. Run automated Vitest integration tests
npm test

# 5. Start the Gateway + Monitoring Portal on http://localhost:4000
npm start
```

### Demo RBAC Credentials
- **Admin** (`admin@gateway.local` / `admin-gateway-password`): Full route CRUD, DLQ replay/resolve, fault injection, monitoring.
- **Operator** (`ops@gateway.local` / `ops-gateway-password`): DLQ replay/resolve, webhook simulation, fault injection, monitoring.
- **Viewer** (`viewer@gateway.local` / `viewer-gateway-password`): Read-only access to metrics, event traces, DLQ, and logs.

## Production & Free Cloud Deployment

- **Docker Compose (Gateway + Redis)**:
  ```bash
  export JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
  docker compose up -d --build
  ```
- **Render (Free Tier)**: Push to GitHub and create a Blueprint from `render.yaml` (optionally paste a free Upstash `REDIS_URL`).
- **Fly.io**: Deploy with `fly.toml` and `Dockerfile` (`fly launch` / `fly deploy`).
- **PM2 / VPS**: Copy `.env.production.example` to `.env`, set `JWT_SECRET` and `REDIS_URL`, run `npm run build:ui`, and start with `pm2 start ecosystem.config.cjs --env production`.

"# Event-Driven-Enterprise-Integration-API-Gateway" 
