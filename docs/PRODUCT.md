# Product Requirements & Roadmap

- **Product:** FR4M3
- **Version:** 1.0
- **Status:** Proposed
- **Audience:** Engineering, product, reviewers
- **Last updated:** 2026-12-26

---

## Part 1: Product Requirements (PRD)

### 1. Product overview

FR4M3 is a video hosting and delivery platform for universities, student clubs, faculty teams, and workshop organizers. It turns uploaded recordings into adaptive-streaming assets, makes them accessible through a web player, and provides basic engagement analytics.

The differentiating value is dependable processing and delivery rather than social features.

### 2. Problem statement

Lecture and workshop recordings are commonly distributed as large files or scattered drive links. This creates several problems:

- Large downloads are inconvenient on mobile or unreliable networks.
- Viewers cannot easily resume at the last watched position.
- Uploaders have little visibility into processing progress.
- There may be no consistent caption or playback experience.
- Owners lack useful, privacy-conscious engagement information.
- A failed conversion process can require manual intervention.

### 3. Target users

| Persona | Needs | Main actions |
|---|---|---|
| Viewer / student | Reliable playback, adaptive quality, captions, resume | Browse, watch, seek, resume |
| Uploader / faculty | Reliable large uploads and clear processing status | Upload, manage, inspect stats |
| Administrator | Governance, moderation, system health | Manage roles, remove content, inspect failures |
| Operator | Safe and observable operations | Deploy, monitor, recover jobs |

### 4. Product goals

1. A supported lecture recording can be uploaded and processed without manual server intervention.
2. A viewer can stream using HLS with available quality levels selected according to network conditions.
3. Uploaders can observe processing status without refreshing the page.
4. Failed or interrupted background work can recover without losing durable jobs.
5. Private content is not accessible without authorization.
6. Playback events can be processed asynchronously for watch history and aggregate analytics.

### 5. Non-goals for v1

- Live streaming or real-time broadcasting.
- DRM or prevention of screen recording.
- Anonymous (unauthenticated) public playback in v1 (all visibility tiers require authentication unless revised later).
- Comments, reactions, chat, or social feeds.
- Payments, subscriptions, or advertising.
- Recommendation systems.
- Native mobile applications.
- Multi-region active-active deployment.
- Enterprise-grade multi-tenant billing.
- Guaranteed protection against an authorized viewer sharing a valid playback link before expiry.

### 6. Scope and prioritization

#### P0 — Required for first usable release

- Registration (`viewer` by default), login, refresh, logout.
- Role-based authorization: `viewer`, `uploader` (admin-granted in v1), `admin`.
- Video metadata creation and management.
- Resumable multipart upload to private object storage.
- Upload completion and media validation.
- Background transcoding to HLS renditions.
- Reliable job processing and publication state machine.
- HLS playback for authorized viewers.
- Private/unlisted/public visibility enforcement (all authenticated in v1).
- Basic library and watch page.
- Health and readiness endpoints.

#### P1 — Required for robust pilot

- Live processing status using Server-Sent Events.
- Redis metadata cache and rate limiting.
- CDN delivery and edge token validation.
- Watch progress and resume playback.
- Event-driven analytics through Redpanda.
- Caption generation as a non-blocking task.
- Operational dashboards and alerts.
- Backup and restore procedure.

#### P2 — Enhancements

- Thumbnail generation (as an optional post-transcode step in the media worker).
- Search by title, course, and tags.
- More detailed engagement analytics.
- Admin interface for failed jobs and reprocessing.
- Additional languages for captions.
- Content retention policies and automated cleanup.
- More advanced capacity and autoscaling policies.

### 7. User journeys

#### 7.1 Upload and publish

1. Uploader signs in.
2. Uploader creates a video record with title, description, visibility, and consent confirmation.
3. Client requests an upload session.
4. API creates a multipart upload in object storage and returns initial/batched presigned part URLs.
5. Client uploads parts directly to storage (requesting more presigned part URLs if needed) and periodically reconciles completed parts.
6. Client requests completion.
7. API verifies object metadata and commits the video state, processing jobs, and outbox records in one database transaction.
8. Outbox relay publishes jobs to RabbitMQ.
9. Workers validate (`ffprobe`) and transcode the source.
10. The publication coordinator verifies all required outputs and marks the video published.
11. Uploader sees completion status.

#### 7.2 Watch a video

1. Viewer opens a video page.
2. API checks visibility and viewer permissions.
3. API issues a short-lived playback token and manifest URL.
4. Player requests the manifest and segments from the CDN.
5. Edge authorization validates the token.
6. CDN serves cached segments or retrieves them from private object storage.
7. Player sends periodic watch heartbeats.
8. Viewer can resume from saved progress on a later visit.

#### 7.3 Recover a failed processing job

1. Operator sees an alert or dead-letter entry.
2. Operator inspects job ID, trace ID, attempt count, and failure reason.
3. Operator fixes the underlying issue.
4. Operator requeues the job using an audited administrative action.
5. Worker safely retries using deterministic output paths and idempotent state transitions.

### 8. Functional requirements

| ID | Requirement | Priority |
|---|---|---|
| PR-F01 | Users can register and authenticate | P0 |
| PR-F02 | Refresh tokens rotate and can be revoked | P0 |
| PR-F03 | Roles and ownership are enforced on every protected action | P0 |
| PR-F04 | Uploaders can create resumable multipart upload sessions | P0 |
| PR-F05 | Uploads can resume after client/network interruption | P0 |
| PR-F06 | Server validates completed media before processing | P0 |
| PR-F07 | Video processing runs asynchronously | P0 |
| PR-F08 | Workers generate configured HLS renditions | P0 |
| PR-F09 | Video is published only after all required outputs are ready | P0 |
| PR-F10 | Authorized viewers can stream HLS | P0 |
| PR-F11 | Private playback requires a valid authorization token | P0 |
| PR-F12 | Uploaders can view current processing state | P1 |
| PR-F13 | Viewers can resume playback | P1 |
| PR-F14 | Watch events are ingested asynchronously | P1 |
| PR-F15 | Owners/admins can view basic analytics | P1 |
| PR-F16 | Captions are generated independently of core publication | P1 |
| PR-F17 | Admins can inspect and recover failed jobs | P1 |
| PR-F18 | Users can search by title and tags | P2 |
| PR-F19 | Optional video thumbnails are generated without blocking publication | P2 |

### 9. Success metrics

These are initial **targets**, not achieved results.

| Metric | Initial target | Measurement |
|---|---:|---|
| API p95 latency, excluding upload transfer | < 300 ms at 100 RPS | k6 + API histograms |
| 10-minute 1080p sample publish time | < 10 minutes on documented hardware | Job timestamps |
| Repeat-view segment CDN cache hit ratio | > 90% in controlled repeat-play test | CDN analytics |
| Processing jobs | Every job reaches success or explicit terminal failure | Job-state audit |
| Lost durable jobs | 0 in defined fault-injection scenarios | Recovery tests |
| Pilot availability | 99% monthly target | Synthetic checks / uptime |
| Upload resume | Resume from last confirmed part | E2E interruption test |

Do not claim a metric until the benchmark procedure, environment, date, and result are recorded.

### 10. Constraints and assumptions

- Initial implementation is by a solo developer, part-time.
- Infrastructure budget is limited.
- First deployment may use one VPS and therefore has a known single-node failure domain.
- Media processing is CPU- and disk-intensive.
- The uploader must have permission/consent to publish the recording.
- Storage and egress costs must be monitored.
- Cloudflare R2, CDN, and edge functionality must be checked against current product capabilities and pricing before production use.

### 11. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Scope too large | Delayed usable release | Deliver P0 before Redpanda/captions/advanced infra |
| Single VPS failure | Full service outage | Backups, restore drills, document single point of failure |
| Transcoding overload | Long queues / API contention | Separate workers, concurrency limits, queue-based scaling |
| Storage/egress cost | Unexpected spend | Quotas, retention, cost dashboard |
| Duplicate messages | Duplicate work or corrupt state | Idempotent consumers and unique constraints |
| Private content leakage | Privacy incident | Private bucket, edge auth, authorization tests |
| Poor observability | Slow diagnosis | Trace propagation and runbooks |
| Provider-specific behaviour | Integration failures | S3-compatible abstraction and contract tests |

### 12. Release acceptance

A pilot release is acceptable when all P0 requirements pass, upload-to-playback E2E works, the failure proof scenarios in [SECURITY_AND_QUALITY.md](SECURITY_AND_QUALITY.md) pass, a backup restore has been demonstrated, and operational dashboards are available.

---

## Part 2: Implementation Roadmap

**Planning horizon:** approximately 12 part-time weeks. Adjust based on actual throughput; quality gates take precedence over calendar dates.

### Milestone 0 — Foundation ✅ Done

**Deliverables:**
- pnpm monorepo with TypeScript strict configuration.
- Shared `config`, `logger`, `contracts`, `db`, `messaging` packages.
- Docker Compose for PostgreSQL 16, Redis 7, RabbitMQ 3.13, Chainguard MinIO.
- Initial 14-table schema and Drizzle migrations.

### Milestone 1 — Core API and upload ✅ Done

- Registration/login/refresh/logout (Fastify 5, Argon2id, HS256 JWT, rotating refresh families, reuse detection, CSRF checks, Token Bucket rate limiting).
- Audited `admin` role promotion (`viewer` → `uploader`/`admin`).
- Video metadata CRUD & visibility enforcement.
- SOLID `MediaStorageProvider` supporting both **S3/MinIO/R2 multipart** (batched presigning, resume/reconcile) and **Cloudinary free-tier `direct_signed`** uploads.
- Idempotent upload completion (`Idempotency-Key`) committing `uploads`, `videos`, `jobs`, and `outbox` in one transaction.

### Milestone 2 — Processing pipeline & notifications 🟡 Core Done

- ✅ RabbitMQ topology (`fr4m3.jobs`, `fr4m3.dlx`, TTL retry ladders, DLQ), publisher confirms, manual acks.
- ✅ Transactional outbox relay (`FOR UPDATE SKIP LOCKED`).
- ✅ Lease-backed transcoder worker + bounded concurrency semaphore + safe `ffprobe`/FFmpeg multi-output HLS arg builders + atomic publication barrier.
- ✅ Durable processing status API (`GET /api/v1/videos/:videoId/processing`).
- ✅ SMTP (`nodemailer`) + HMAC-SHA256 signed inbound/outbound webhooks with per-channel idempotency.
- ⏳ Remaining: wire real S3/Cloudinary download + FFmpeg execution + HLS segment upload inside `apps/transcoder/src/index.ts`.

### Milestone 3 — Playback, Redis, CDN (Weeks 5–6)

- HLS player and playback authorization.
- Redis metadata cache, rate limiting, and SSE progress.
- R2 integration, CDN and edge authorization, and cache policy verification.

**Exit criteria:** authorized playback works through CDN; cache behaviour and private access tests pass.

### Milestone 4 — Analytics and captions (Weeks 7–8)

- Watch heartbeat, Redpanda topic and producer, consumer groups.
- Deduplication, offset handling, daily analytics aggregates.
- Optional caption worker.

**Exit criteria:** replayed event stream does not double-count; caption failure does not block publication.

### Milestone 5 — Deployment (Weeks 9–10)

- Production Docker images, GHCR, GitHub Actions.
- Terraform baseline, k3s manifests, Argo CD, secrets management.
- KEDA scaling experiment.

**Exit criteria:** commit-to-deploy pipeline and rollback are demonstrated.

### Milestone 6 — Production engineering (Weeks 11–12)

- OpenTelemetry traces, Prometheus/Grafana/Loki, alerts and runbooks.
- k6 benchmark suite, failure injection, backup/restore drill, security review.
- Architecture and benchmark documentation.

**Exit criteria:** proof scenarios pass and results are published with reproducible methodology.

### Scope control

If time is constrained, cut in this order:
1. Search and thumbnails.
2. Captions.
3. Advanced analytics.
4. Redpanda (use a simple durable DB-backed event path until needed).
5. Kubernetes and Argo CD (ship with Compose or a simpler deployment).

Do not cut authorization, durable job state, idempotency, upload correctness, or backup verification.
