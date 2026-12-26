# FR4M3

**Distributed Video Processing and Delivery Platform**

FR4M3 is a backend-intensive platform for uploading, processing, storing, and streaming recorded lectures. Its primary engineering focus is reliable asynchronous processing, event-driven analytics, efficient media delivery, and production-style operations.

> **Project status:** **Milestone 0, Milestone 1 (auth, admin, videos, uploads), and Milestone 2 core (outbox relay, RabbitMQ, transcoder lease worker, SMTP/webhook notifications, processing status API) are implemented and verified** (14 test files, 47/47 tests passing against live PostgreSQL + RabbitMQ). Real FFmpeg S3/Cloudinary download/upload wiring, HLS playback/CDN, SSE, and Redpanda analytics are upcoming milestones. All performance figures in this repository remain targets until measured.

## Product in one sentence

Upload a lecture once; FR4M3 reliably creates adaptive-bitrate HLS renditions, publishes them only when complete, notifies the owner via SMTP/webhook, and delivers them through a CDN while processing playback events asynchronously.

## Core engineering objectives

- Resumable direct-to-object-storage uploads (S3/MinIO/R2 multipart **or** Cloudinary free-tier signed direct upload behind a SOLID `MediaStorageProvider` seam).
- Reliable background processing with retries, leases, idempotency, bounded concurrency, and dead-letter handling.
- Transactional outbox (`FOR UPDATE SKIP LOCKED`) for PostgreSQL-to-RabbitMQ consistency.
- SMTP email + HMAC-SHA256 signed webhook notifications with per-channel idempotency.
- Token Bucket rate limiting (flat for auth, weighted by MiB for uploads).
- Redis (M3) for caching, shared distributed rate limiting, and ephemeral SSE progress fan-out.
- Redpanda (M4, Kafka-compatible API) for replayable playback event streams.
- HLS packaging and CDN delivery with edge authorization (M3).
- Automated CI/CD, IaC, observability, and recovery (M5–M6).

## Documentation map

| Document | Purpose |
|---|---|
| **[Setup Guide](docs/SETUP_GUIDE.md)** | Step-by-step local setup (Docker Compose, `.env` for S3/MinIO or Cloudinary, SMTP/webhook, migrations, tests, troubleshooting) |
| **[Complete Workflow](docs/WORKFLOW.md)** | Simple end-to-end guide: user flows, data flow, network flow, state transitions, and failure recovery |
| **[Module Playbook](docs/PLAYBOOK.md)** | Living map of implemented modules, files, dependencies, and SOLID architecture |
| [Product & Roadmap](docs/PRODUCT.md) | Personas, P0/P1/P2 requirements, targets, risks, milestone status, and scope-cut order |
| [Architecture & Reliability](docs/ARCHITECTURE.md) | System context, deployable units, state machines, rate-limit algorithms, TRD standards, and failure matrix |
| [Data, API & Event Contracts](docs/CONTRACTS.md) | PostgreSQL 14-table schema, REST API, error codes, RabbitMQ topology, and Redpanda event schemas |
| [ADRs](docs/ADRS.md) | All 10 architecture decision records (ADR-001 through ADR-010) |
| [Security & Quality](docs/SECURITY_AND_QUALITY.md) | Threat model, auth/authz, webhook HMAC, testing pyramid, 12 proof scenarios, and evidence rules |
| [Operations](docs/OPERATIONS.md) | DevOps/CI-CD/Infra, observability & alerts, SLOs, capacity planning, and all 5 operational runbooks |

## Current stack

- **Runtime:** TypeScript (strict), Node.js 22+, pnpm workspaces
- **API:** Fastify 5 (`@fastify/cookie`, `@fastify/cors`, `@fastify/helmet`)
- **Auth & Security:** Argon2id (`argon2`), HS256 JWT (`jose`), CSRF Origin checks, HMAC-SHA256 webhooks
- **Validation:** Zod
- **Database:** PostgreSQL 16, Drizzle ORM (14 tables, `UNIQUE NULLS NOT DISTINCT`, partial outbox index)
- **Messaging:** RabbitMQ 3.13 (`amqplib` ConfirmChannel, TTL retry ladders, DLQ)
- **Notifications:** `nodemailer` (SMTP) + signed outbound/inbound HTTP webhooks
- **Object storage:** S3-compatible (Chainguard MinIO locally / Cloudflare R2 or AWS S3 in prod) **or** Cloudinary free-tier (`direct_signed`)
- **Media:** FFmpeg, `ffprobe`, HLS (argument arrays, no shell interpolation)
- **Local infra:** Docker Compose (PostgreSQL 16, Redis 7, RabbitMQ 3.13, Chainguard MinIO)
- **Testing:** Vitest (14 suites / 47 tests passing)
- **Planned (M3–M6):** Redis client adapter, Cloudflare CDN & Worker, Redpanda, Next.js + `hls.js`, Terraform, k3s, Argo CD, KEDA, OpenTelemetry/Prometheus/Grafana/Loki, Playwright, k6

## Architectural principles

1. PostgreSQL is the source of truth for users, videos, uploads, jobs, renditions, audit logs, and durable state.
2. Object storage holds source media and immutable published media artifacts.
3. RabbitMQ transports work; it is not the system of record for job state.
4. Redpanda (M4) transports replayable domain/telemetry events; it is not a replacement for the job queue.
5. At-least-once delivery is assumed. Consumers must be idempotent.
6. A video is not published until every required rendition is verified and its manifests are written.
7. The API never proxies multi-gigabyte upload or playback traffic.
8. Services remain stateless where practical and scale according to their workload.
9. Every important operation is observable through correlated logs, metrics, and traces.
10. Architecture complexity must be justified by a product or operational requirement.

## Current repository structure

```text
apps/
  api/              # Fastify 5 server (auth, admin, videos, uploads, processing, outbox-relay, notifications)
  transcoder/       # RabbitMQ video.transcode worker (lease manager, FFmpeg/ffprobe helpers, concurrency semaphore)
packages/
  contracts/        # Zod schemas, UUIDv7 IDs, AppError envelope, state transition guards
  config/           # Startup env validation (conditional S3 vs Cloudinary, SMTP, webhook)
  db/               # Drizzle schema (14 tables), migrations, client handle
  logger/           # Structured JSON logger with secret & presigned-URL redaction
  messaging/        # RabbitMQ topology, publisher confirms, manual-ack consumers, retry/DLQ routing
infra/
  docker/           # docker-compose.yml (PostgreSQL, Redis, RabbitMQ, Chainguard MinIO)
docs/               # Setup guide, workflow, playbook, architecture, contracts, ADRs, operations
```

## Quick start

```bash
pnpm install
cp .env.example .env          # set JWT_ACCESS_SECRET & PLAYBACK_TOKEN_SECRET (>= 16 chars)
pnpm compose:up               # starts PostgreSQL, Redis, RabbitMQ, MinIO
set -a && source .env && set +a
pnpm db:migrate               # applies 14-table schema
pnpm test                     # runs all 14 suites (47 tests)
```

See [docs/SETUP_GUIDE.md](docs/SETUP_GUIDE.md) for the full walkthrough (including Cloudinary free-tier, SMTP, and troubleshooting).
