# Architecture Decision Records (ADRs)

ADRs capture decisions, context, alternatives, and consequences. A decision can be revisited when evidence changes.

**Status vocabulary:** `Proposed` (under consideration) · `Accepted` (current decision) · `Superseded` (replaced by a later ADR) · `Deprecated` (retained for history)

| ID | Title | Status | Date |
|---|---|---|---|
| [ADR-001](#adr-001-modular-services-before-microservices) | Modular services before microservices | Accepted | 2026-12-26 |
| [ADR-002](#adr-002-postgresql-as-source-of-truth) | PostgreSQL as source of truth | Accepted | 2026-12-26 |
| [ADR-003](#adr-003-rabbitmq-for-background-jobs) | RabbitMQ for background jobs | Accepted | 2026-12-26 |
| [ADR-004](#adr-004-redpanda-for-event-streams) | Redpanda for event streams | Proposed | 2026-12-26 |
| [ADR-005](#adr-005-transactional-outbox) | Transactional outbox | Accepted | 2026-12-26 |
| [ADR-006](#adr-006-direct-upload-via-solid-provider-abstraction) | Direct upload via SOLID provider abstraction | Accepted | 2026-12-26 |
| [ADR-007](#adr-007-hls-and-immutable-versioned-media) | HLS and immutable versioned media | Accepted | 2026-12-26 |
| [ADR-008](#adr-008-redis-is-disposable-infrastructure) | Redis is disposable infrastructure | Accepted | 2026-12-26 |
| [ADR-009](#adr-009-sse-for-one-way-progress) | SSE for one-way progress | Accepted | 2026-12-26 |
| [ADR-010](#adr-010-k3s-as-a-learning-and-pilot-target) | k3s as a learning and pilot target | Proposed | 2026-12-26 |

---

## ADR-001: Modular services before microservices

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** The system has different workloads (HTTP, CPU-heavy media processing, event consumption), but a solo developer has limited operational capacity.

**Decision:** Begin with a modular API and separately deployable workers. Extract additional services only when independent scaling, ownership, security, or release cadence justifies it.

**Alternatives:** One monolith process (simpler, couples CPU-heavy work to API availability); many microservices immediately (high operational and debugging cost).

**Consequences:** API and workers scale independently while domain logic stays understandable. Shared database boundaries require discipline and may create coupling.

---

## ADR-002: PostgreSQL as source of truth

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** Video state, upload sessions, job state, and user permissions require durable transactional updates.

**Decision:** PostgreSQL is authoritative for business state and job lifecycle. Redis and brokers are not sources of truth.

**Consequences:** Needs migrations, transaction design, indexes, and backup operations. Gains strong constraints and transactional outbox support.

---

## ADR-003: RabbitMQ for background jobs

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** Transcoding and caption generation are discrete tasks requiring acknowledgement, retries, dead-letter handling, and bounded in-flight work.

**Decision:** Use RabbitMQ for task delivery with durable queues, persistent messages, manual acknowledgements, publisher confirms, retry routing, and DLQ.

**Alternatives:** Kafka (excellent event log/replay model, less natural for per-task ack and retry routing); DB polling only (fewer dependencies, less suited to higher-throughput dispatch).

**Consequences:** Adds broker operations and topology management. Consumers must still be idempotent because delivery can be duplicated.

---

## ADR-004: Redpanda for event streams

- **Status:** Proposed · **Date:** 2026-12-26

**Context:** Playback telemetry has multiple consumers and benefits from retention, replay, partitioning, and consumer groups.

**Decision:** Use Redpanda's Kafka-compatible API for watch events after the core pipeline is stable. Do not make it a P0 dependency.

**Alternatives:** RabbitMQ fanout (not a retained replayable event log by default); PostgreSQL event table (simpler initial option for low volume).

**Consequences:** Adds operational complexity and partition/offset management. Keep only if the analytics use case justifies it.

---

## ADR-005: Transactional outbox

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** Updating PostgreSQL and publishing to RabbitMQ are two separate operations. A crash between them can lose work or create inconsistent state.

**Decision:** Write job state and outbox intent in the same database transaction. A relay publishes outbox rows and marks them sent after publisher confirmation.

**Consequences:** Relay can publish duplicates if it crashes after publish before marking sent. Consumers must be idempotent. Outbox retention and monitoring are required.

---

## ADR-006: Direct upload via SOLID provider abstraction

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** Large uploads should not consume API memory, bandwidth, or request timeouts, and the project should support both S3-compatible object storage (MinIO / R2 / AWS S3) and free-tier alternatives like Cloudinary without rewriting upload business logic.

**Decision:** Define a base `MediaStorageProvider` port and a segregated `MultipartUploadProvider` capability (ISP). S3/MinIO/R2 uses presigned multipart uploads; Cloudinary uses `direct_signed` authenticated uploads. Both transfer media directly from client to storage and verify assets before committing jobs/outbox.

**Consequences:** Client handles the strategy returned by session creation (`multipart` vs `direct_signed`). Adding future providers requires only a new adapter and one factory branch.

---

## ADR-007: HLS and immutable versioned media

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** Viewers have varied bandwidth and repeated segment delivery should be cacheable.

**Decision:** Generate HLS renditions with aligned segment boundaries and publish immutable versioned paths. Write the master playlist only after all required rendition playlists and segments are verified.

**Consequences:** Many small objects are created. Re-encoding creates a new version. CDN cache invalidation is simpler for immutable paths.

---

## ADR-008: Redis is disposable infrastructure

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** Redis is useful for caching, rate limiting, and progress fan-out, but cache loss must not corrupt core workflow state.

**Decision:** Use Redis only for disposable/ephemeral state. PostgreSQL remains authoritative. Application paths must degrade safely when Redis is unavailable.

**Consequences:** Cache misses and progress notification gaps are expected. SSE clients recover current state from the API/database.

---

## ADR-009: SSE for one-way progress

- **Status:** Accepted · **Date:** 2026-12-26

**Context:** The browser needs server-to-client processing updates. It does not need a persistent bidirectional channel for this feature.

**Decision:** Use Server-Sent Events for processing progress. Use Redis Pub/Sub as ephemeral fan-out and PostgreSQL/API reads for recovery.

**Alternatives:** WebSockets (adds protocol and connection management without current need); polling (simpler, less responsive, creates repeated requests).

**Consequences:** SSE reconnect and proxy timeout behaviour must be handled. It is not a durable event log.

---

## ADR-010: k3s as a learning and pilot target

- **Status:** Proposed · **Date:** 2026-12-26

**Context:** The project should demonstrate container orchestration and GitOps without requiring a large managed Kubernetes bill.

**Decision:** Use k3s on a VPS after the Compose deployment is stable. Explicitly document that a single-node cluster is not highly available.

**Alternatives:** Docker Compose in production (simpler, adequate for small pilot); managed Kubernetes (more features, higher cost and setup burden).

**Consequences:** Demonstrates Kubernetes operations but inherits the host's single failure domain. Backups and restore drills remain essential.
