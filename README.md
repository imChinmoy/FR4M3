# FR4M3

**Distributed Video Processing and Delivery Platform**

FR4M3 is a backend-intensive platform for uploading, processing, storing, and streaming recorded lectures. Its primary engineering focus is reliable asynchronous processing, event-driven analytics, efficient media delivery, and production-style operations.

> **Project status:** Planning / implementation blueprint. All performance figures in this repository are targets until measured. Do not present targets as achieved results. All provider-specific configuration must be validated against current provider documentation before deployment.

## Product in one sentence

Upload a lecture once; FR4M3 reliably creates adaptive-bitrate HLS renditions, publishes them only when complete, and delivers them through a CDN while processing playback events asynchronously.

## Core engineering objectives

- Resumable direct-to-object-storage uploads.
- Reliable background processing with retries, leases, idempotency, and dead-letter handling.
- Transactional outbox for database-to-message-broker consistency.
- Redis for caching, rate limiting, and ephemeral progress fan-out.
- RabbitMQ for task/job delivery and Redpanda (Kafka-compatible API) for replayable event streams.
- HLS packaging and CDN delivery with edge authorization.
- Automated CI/CD, infrastructure as code, deployment, observability, and recovery.
- Measured load, failure, and recovery behaviour.

## Documentation map

Read in this order:

| Document | Contents |
|---|---|
| [Module Playbook](docs/PLAYBOOK.md) | Living map of implemented modules, end-to-end flows, files, dependencies, and SOLID storage providers |
| [Product & Roadmap](docs/PRODUCT.md) | Personas, requirements (P0/P1/P2), user journeys, targets, risks, 12-week milestones, scope-cut order |
| [Architecture & Reliability](docs/ARCHITECTURE.md) | System context, deployable units, state machines, TRD standards, outbox, leases, retry & failure matrix |
| [Data, API & Event Contracts](docs/CONTRACTS.md) | PostgreSQL schema, REST API specification, RabbitMQ jobs, Redpanda events & evolution rules |
| [ADRs](docs/ADRS.md) | All 10 architecture decision records (ADR-001 through ADR-010) and status vocabulary |
| [Security & Quality](docs/SECURITY_AND_QUALITY.md) | Threat model, auth/authz, worker isolation, privacy, testing pyramid, 12 proof scenarios, evidence rules |
| [Operations](docs/OPERATIONS.md) | DevOps/CI-CD/Infra, observability & alerts, SLOs, capacity planning, and all 5 operational runbooks |

## Proposed stack

- **Runtime:** TypeScript (strict), Node.js LTS, pnpm workspaces
- **API:** Fastify 5
- **Database:** PostgreSQL (15+), Drizzle ORM
- **Cache / ephemeral coordination:** Redis
- **Task broker:** RabbitMQ
- **Event streaming:** Redpanda (Kafka-compatible API; P1, deferred behind `ADR-004`)
- **Media:** FFmpeg, `ffprobe`, HLS
- **Object storage:** Cloudflare R2 in production; MinIO locally
- **CDN / edge:** Cloudflare CDN and Worker
- **Frontend:** Next.js, `hls.js`
- **Containers / orchestration:** Docker, Kubernetes via k3s (P1/pilot, `ADR-010`)
- **Infrastructure:** Terraform
- **Delivery:** GitHub Actions, GHCR, Argo CD
- **Autoscaling:** KEDA (post-MVP)
- **Observability:** OpenTelemetry, Prometheus, Grafana, Loki
- **Testing:** Vitest, Supertest, Testcontainers, Playwright, k6

## Architectural principles

1. PostgreSQL is the source of truth for users, videos, uploads, jobs, renditions, and durable application state.
2. Object storage holds source media and immutable published media artifacts.
3. RabbitMQ transports work; it is not the system of record for job state.
4. Redpanda transports replayable domain/telemetry events; it is not a replacement for the job queue.
5. At-least-once delivery is assumed. Consumers must be idempotent.
6. A video is not published until every required rendition is verified and its manifests are written.
7. The API never proxies multi-gigabyte upload or playback traffic.
8. Services remain stateless where practical and scale according to their workload.
9. Every important operation is observable through correlated logs, metrics, and traces.
10. Architecture complexity must be justified by a product or operational requirement.

## Suggested repository structure

```text
apps/
  api/
  transcoder/       # validation, HLS transcoding, and optional post-transcode thumbnails
  captioner/        # P1 optional speech-to-text / WebVTT worker
  analytics/        # P1 Redpanda event consumer
  web/
packages/
  contracts/        # Zod schemas, shared types, generated OpenAPI
  config/
  db/
  logger/
  observability/
infra/
  docker/
  terraform/
  kubernetes/
  argocd/
  grafana/
load/
docs/
```

## Local development direction

Start with Docker Compose and MinIO. Do not start by deploying the complete production stack. Add infrastructure progressively as each milestone requires it.

## Definition of done

A feature is not done merely because its happy path works. It should include relevant validation, authorization, error handling, tests, logs/metrics, documentation, and a demonstrated failure/recovery path where applicable.
