# System Architecture, Technical Requirements & Reliability

- **Product:** FR4M3
- **Version:** 1.0
- **Status:** Proposed

---

## Part 1: System Architecture

### 1. Architectural style

FR4M3 uses a modular application architecture with independently scalable worker processes and event-driven integration. It is not intended to begin as a large collection of tiny microservices ([ADR-001](ADRS.md#adr-001-modular-services-before-microservices)).

Initial deployable units:

1. **API:** authentication, metadata, upload orchestration, playback authorization, SSE.
2. **Transcoder worker:** media validation (`ffprobe`), HLS generation, publication coordination (and optional P2 thumbnail generation as a non-blocking step).
3. **Caption worker (P1):** optional speech-to-text and WebVTT generation.
4. **Analytics consumer (P1):** playback event processing and aggregation.
5. **Web client:** uploader, library, watch page, admin tools.
6. **Outbox relay:** may run within API initially, separated if throughput/operational needs justify it.

Services may share one PostgreSQL cluster initially, with explicit table ownership and migration discipline.

### 2. Context diagram

```mermaid
flowchart LR
  Viewer[Viewer / Uploader] --> Web[Next.js Web App]
  Web --> API[FR4M3 API]
  Web -->|Presigned multipart upload| Object[(Private Object Storage)]
  Web -->|HLS playback| CDN[CDN + Edge Authorization]
  CDN --> Object
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis)]
  PG --> Relay[Transactional Outbox Relay]
  Relay --> RMQ[RabbitMQ]
  RMQ --> Transcoder[Transcoding Workers]
  RMQ --> Captioner[Caption Workers]
  Transcoder --> Object
  Transcoder --> PG
  Captioner --> Object
  Captioner --> PG
  Web -->|Watch events| Ingest[Event Ingestion]
  Ingest --> Redpanda[Redpanda]
  Redpanda --> Analytics[Analytics Consumers]
  Analytics --> PG
```

### 3. Component responsibilities

| Component | Owns / responsible for | Must not do |
|---|---|---|
| API | Auth, authorization, metadata, upload orchestration, playback token issuance | Transcode media or proxy large files |
| PostgreSQL | Durable business and workflow state | Act as a high-volume event bus |
| Redis | Cache, rate-limit counters, transient progress fan-out | Be the only record of a job or permission |
| Outbox relay | Publish committed outbox records | Invent business state not committed in DB |
| RabbitMQ | Deliver bounded background tasks | Be the analytics event archive |
| Transcoder | Validate and transform source media | Publish incomplete manifests |
| Captioner | Generate optional caption artifacts | Block video publication |
| Redpanda | Retain and distribute event streams | Replace task lifecycle state |
| Analytics consumers | Build read models and aggregates | Assume events arrive exactly once |
| Object storage | Store originals and immutable renditions | Be publicly writable |
| CDN/edge | Authorize and cache media delivery | Bypass authorization for private assets |

### 4. Upload-to-publication sequence

```mermaid
sequenceDiagram
  participant U as Uploader
  participant A as API
  participant S as Object Storage
  participant D as PostgreSQL
  participant O as Outbox Relay
  participant Q as RabbitMQ
  participant W as Transcoder

  U->>A: Create upload session
  A->>D: Create upload + video records
  A->>S: Initiate multipart upload
  A-->>U: Upload ID + initial/batched presigned URLs
  U->>S: Upload parts directly
  U->>A: Complete upload
  A->>S: Complete multipart upload & verify metadata
  A->>D: Transaction: processing state + jobs + outbox
  O->>D: Claim unsent outbox rows
  O->>Q: Publish persistent message
  Q-->>O: Publisher confirm
  O->>D: Mark outbox row sent
  Q->>W: Deliver job
  W->>S: Read source / write HLS outputs
  W->>D: Commit renditions + job result
  W-->>Q: Ack after durable commit
```

### 5. State machines

#### Job state machine

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running: worker claims job
  running --> succeeded: output committed
  running --> retrying: transient failure
  retrying --> queued: retry becomes available
  running --> failed: permanent error / attempts exhausted
  queued --> cancelled: admin cancellation
  failed --> queued: audited manual retry
```

A lease protects a running job. A worker periodically renews its lease. A job with an expired lease can be reclaimed. The database remains authoritative.

#### Video state machine

```mermaid
stateDiagram-v2
  [*] --> uploading
  uploading --> processing: upload completed and accepted
  uploading --> failed: invalid / expired upload
  processing --> published: all required renditions ready
  processing --> failed: terminal processing failure
  published --> deleting: owner/admin deletion
  deleting --> deleted: objects removed / access blocked
```

### 6. Storage layout

```text
originals/{videoId}/{uploadVersion}/source
videos/{videoId}/{version}/master.m3u8
videos/{videoId}/{version}/{height}/index.m3u8
videos/{videoId}/{version}/{height}/seg_00001.ts
videos/{videoId}/{version}/captions/{language}.vtt
videos/{videoId}/{version}/thumbnails/poster.jpg   # optional P2
```

Versioned output paths make published assets immutable and simplify CDN caching. A re-encode creates a new version rather than mutating files that viewers may already be using.

### 7. Caching and invalidation

- Video metadata cache: short TTL (e.g. 5 minutes).
- Rate-limit counters: TTL equal to the rate-limit window.
- Progress fan-out: ephemeral; current state is re-read from PostgreSQL after SSE reconnect.
- HLS segments: long-lived immutable cache.
- Master and rendition manifests: cache policy must account for versioned immutability and authorization.
- On metadata update, commit DB transaction first, then invalidate/update cache.
- If invalidation fails, TTL bounds staleness; correctness-sensitive authorization always checks authoritative state or a safely bounded token.

### 8. Scaling boundaries

- API replicas scale on CPU, latency, and request rate.
- Transcoder workers scale on queue depth and processing utilization, with strict concurrency limits.
- Caption workers scale independently due to different CPU/provider constraints.
- Analytics consumers scale up to the useful partition count.
- PostgreSQL scales vertically first for this project; avoid premature sharding.
- CDN absorbs repeat segment delivery and reduces origin load.

### 9. Known limitations

- A single-node k3s deployment is not highly available.
- One PostgreSQL cluster is a shared failure and scaling boundary.
- Redis Pub/Sub messages can be lost while subscribers are disconnected; clients must recover current state from the database.
- CDN token validation is access control, not DRM.
- Redpanda and RabbitMQ add operational complexity; keep one broker until the distinct analytics use case is implemented and measured.

---

## Part 2: Technical Requirements (TRD)

### 10. System boundaries & external dependencies

- **In scope:** Web client, REST API, auth/authz, multipart upload orchestration, PostgreSQL, Redis, RabbitMQ, Redpanda, FFmpeg workers, object storage, CDN delivery, CI/CD, IaC, monitoring, and recovery.
- **External dependencies:** S3-compatible object storage (MinIO locally, R2 target), CDN and edge compute provider, optional speech-to-text provider for captions, container registry, VPS or Kubernetes infrastructure.

### 11. Runtime and implementation standards

- TypeScript with strict compiler settings.
- Node.js LTS pinned in `.nvmrc` or toolchain config.
- pnpm workspaces for monorepo management.
- Fastify 5 for HTTP APIs.
- Drizzle ORM with SQL migrations (PostgreSQL 15+).
- Zod schemas for runtime validation and shared contracts; OpenAPI generated from or kept consistent with API contracts.
- Structured JSON logging and UTC timestamps (`timestamptz`) in storage and event contracts.
- **Identifiers:** UUIDv7 consistently across database primary keys, API responses, and SSE/event IDs (UUID-typed in PostgreSQL and naturally time-sortable).
- Configuration validated at process startup; no secrets committed to source control.

### 12. Functional technical requirements

| ID | Requirement |
|---|---|
| TR-F01 | Access tokens have a short lifetime; refresh tokens rotate on use |
| TR-F02 | Passwords are hashed with Argon2id |
| TR-F03 | Uploads use direct multipart transfer to private object storage |
| TR-F04 | Upload completion is idempotent |
| TR-F05 | Server validates media with `ffprobe` in the worker before transcoding |
| TR-F06 | Transcoding runs outside the API process |
| TR-F07 | HLS renditions use aligned segment boundaries/keyframes |
| TR-F08 | Publication is atomic from the viewer's perspective |
| TR-F09 | RabbitMQ consumers acknowledge only after durable completion |
| TR-F10 | Database state and outbound messages use a transactional outbox |
| TR-F11 | Consumers tolerate duplicate delivery |
| TR-F12 | Long-running jobs use renewable leases and recover after lease expiry |
| TR-F13 | Progress is distributed through Redis Pub/Sub or Streams and exposed by SSE |
| TR-F14 | Watch events are published to Redpanda with stable event IDs |
| TR-F15 | Analytics consumers deduplicate and commit offsets safely |
| TR-F16 | CDN edge authorization runs before protected object delivery |
| TR-F17 | All services expose liveness and readiness checks |
| TR-F18 | Trace context is propagated across HTTP and message boundaries |

### 13. Non-functional requirements

- **Performance:** API p95 < 300 ms at 100 RPS (excluding upload transfer) under documented test env; API never buffers large media; worker concurrency bounded; immutable HLS segments cached long-term.
- **Reliability:** At-least-once broker baseline; durable intent committed in PostgreSQL before publish; idempotent outcomes; crash-safe lease recovery; no partial rendition published.
- **Scalability:** Stateless API/workers; independent transcoder scaling; analytics scaling via partitions; bounded DB connection pools; monitored broker/Redis capacity.
- **Security & privacy:** Private bucket; server-generated object keys; server-side role/ownership checks; short-lived scoped playback tokens; upload size/duration/codec/resource limits; minimized data collection.
- **Operability:** Correlation IDs on every request/job; structured logs with `service`, `environment`, `traceId`, request/job ID; dashboards/alerts; automated restore-tested backups; compatible migrations and rollback.

### 14. Upload & media processing requirements

- **Upload:** Max source size configurable (initial target 2 GiB). Multipart part size configurable (initial target 10 MiB; verify provider minimums/limits). Session expiry initial target 24 hours of inactivity. Because a 2 GiB upload requires ~205 parts, presigned URLs are issued in batches via the upload API rather than dumped all at once if desired. Client can reconcile completed parts; completion validates expected size/metadata; scheduled job aborts abandoned multipart uploads. API never returns storage credentials.
- **Media validation & transcoding:** `ffprobe` validates container, streams, duration, dimensions, and supported codecs inside the worker (never in the API). FFmpeg invoked with argument array (never shell interpolation), non-root, with CPU/memory/disk/time limits. Initial renditions: `360p`, `720p`, `1080p`, bounded by source dimensions. Target HLS segment duration: 6 seconds.
- **Transcode job granularity & alignment:** Prefer a **single multi-output FFmpeg job per video version** (`rendition = "all"`) so the source file is downloaded once and keyframe/segment alignment is guaranteed across renditions. If later split into parallel per-rendition jobs (`"360"`, `"720"`, `"1080"`), use a shared ephemeral source or cache and enforce aligned keyframes explicitly (e.g., `-force_key_frames "expr:gte(t,n_forced*6)" -sc_threshold 0`). Upload segments before rendition playlists; write `master.m3u8` only after every required rendition is verified.

### 15. Technical assumptions requiring validation

- Provider multipart upload limits, minimum part size, and checksum behaviour.
- CDN edge runtime support for token validation and cache-key normalization.
- R2 egress/pricing and CDN integration details.
- RabbitMQ consumer timeout and maximum message size configuration.
- Redpanda resource requirements on the chosen host.
- FFmpeg throughput on selected CPU architecture.
- KEDA scaler support and metric source for the selected queue configuration.

---

## Part 3: Reliability and Failure Handling

### 16. Delivery semantics

Assume at-least-once delivery from RabbitMQ and Redpanda. Duplicate delivery is normal and must be safe. Exactly-once delivery across DB, broker, object store, and external APIs is not assumed. Instead: persist intent transactionally, use stable IDs, make handlers idempotent, write deterministic output paths, deduplicate events, and commit acks/offsets only after durable side effects.

### 17. Transactional outbox

The API transaction that moves a video to `processing` also inserts job rows and outbox rows. The relay:
1. Claims a batch using `FOR UPDATE SKIP LOCKED`.
2. Publishes persistent messages with publisher confirms.
3. Marks rows sent after confirmation.
4. Retries unsent rows after transient errors.

If the relay crashes after publish before marking the row sent, it may publish again; consumers must therefore be idempotent.

### 18. Job leases

- Worker claims job through a conditional update with owner (`locked_by`) and expiry (`lease_until`).
- Worker renews lease periodically (e.g. every 30 seconds) and stops mutating outputs if it can no longer prove ownership.
- Expired leases are eligible for recovery. Lease duration/renewal cadence must account for pauses and long FFmpeg operations.
- A lease is not a substitute for idempotency; use fencing/version checks where concurrent writes could be harmful.

### 19. Retry policy

Suggested initial delays: **30 seconds, 2 minutes, 10 minutes**, then terminal failure (with jitter to avoid retry storms).
- **Permanent:** invalid media, unsupported codec, policy violation — do not retry automatically.
- **Transient:** network timeout, temporary storage/broker outage, worker interruption — retry.
- **Unknown:** bounded retries with diagnostic logging, then dead-letter.

### 20. Failure matrix

| Failure | Expected behaviour |
|---|---|
| API crashes before DB transaction commits | No job intent is committed |
| API crashes after commit before publish | Outbox relay publishes later |
| Relay crashes after publish before marking sent | Duplicate message; consumer safely ignores/reconciles |
| Worker crashes during FFmpeg | Message redelivered or lease expires; job retried |
| Worker crashes after upload before DB commit | Deterministic output overwritten/reconciled on retry |
| Worker crashes after DB commit before ack | Redelivery sees succeeded job and acknowledges |
| Duplicate job message | One logical job outcome |
| RabbitMQ unavailable | Outbox remains pending |
| Redis unavailable | Cache bypass/fallback; progress notification may pause |
| Redpanda unavailable | Event ingestion buffers/retries with bounded policy; no unbounded API memory queue |
| Analytics consumer crashes after DB commit before offset commit | Duplicate event; deduplication prevents duplicate effect |
| CDN unavailable | Playback may fail; origin fallback only if configured and safe |
| Storage unavailable | Upload/processing retries; API reports dependency issue |
| PostgreSQL unavailable | Readiness fails; do not accept operations requiring durable writes |

### 21. Publication barrier

A video must not become visible as `published` until:
- All required rendition rows in `video_renditions` are verified and jobs succeeded.
- Every expected segment exists and has plausible size/metadata.
- Rendition playlists are written.
- Master playlist is written last.
- Publication metadata (`published_version`, `status = 'published'`) is committed.

The master playlist is the viewer-facing publication boundary.

### 22. Graceful shutdown

On `SIGTERM`: stop accepting new work and consuming new messages; finish within the configured grace period if safe, otherwise stop renewing the lease and requeue/nack unacknowledged work; close DB, broker, and telemetry clients. Never acknowledge an unfinished job.

### 23. Recovery objectives

Initial targets to validate (not guarantees):
- **RPO:** up to 24 hours for database data with daily backups; improve with WAL/PITR if required.
- **RTO:** under 2 hours for a documented single-node restore exercise.
- **Job recovery:** no manual database edits required for transient failures after dependency recovery and lease/retry delay.
