# FR4M3 Module Playbook

Living map of every module currently implemented in FR4M3: what it owns, how it works end to end, which files belong to it, and what it depends on. Update this file whenever a module is added or changed.

---

## 1. Repository & Dependency Map

```mermaid
flowchart TD
  Contracts["@fr4m3/contracts"]
  Config["@fr4m3/config"]
  Logger["@fr4m3/logger"]
  DB["@fr4m3/db"]
  API["@fr4m3/api (Fastify 5)"]
  Transcoder["@fr4m3/transcoder"]

  API --> Contracts
  API --> Config
  API --> Logger
  API --> DB
  Transcoder --> Contracts
  Transcoder --> Config
  Transcoder --> Logger
  Transcoder --> DB
```

| Package | Role | Key Files | External Deps |
|---|---|---|---|
| `@fr4m3/contracts` | Shared Zod schemas, UUIDv7 IDs, `AppError` envelope, video/job state guards, notification & webhook contracts | `packages/contracts/src/index.ts`, `src/internal/{auth,videos,admin,notifications,domain,errors,id,messages}.ts` | `zod` |
| `@fr4m3/config` | Startup env validation (S3 vs Cloudinary, SMTP, webhook, outbox); frozen config; never leaks secrets | `packages/config/src/index.ts` | `zod` |
| `@fr4m3/logger` | Structured JSON logger with trace/job bindings and secret/presigned-URL redaction | `packages/logger/src/index.ts` | none |
| `@fr4m3/db` | Drizzle schema (14 tables), SQL migrations, connection handle, re-exported Drizzle helpers | `packages/db/src/{index,schema,migrate}.ts`, `drizzle/0000_*.sql` | `drizzle-orm`, `postgres` |
| `@fr4m3/messaging` | RabbitMQ topology (`fr4m3.jobs`, `fr4m3.dlx`, TTL retry queues, DLQ), publisher confirms, manual-ack consumers | `packages/messaging/src/{index,topology,rabbitmq}.ts` | `amqplib` |
| `@fr4m3/api` | Modular Fastify 5 HTTP server, auth/RBAC, videos, SOLID upload pipeline, admin, processing, outbox relay, SMTP/webhook notifications | `apps/api/src/{index,app}.ts`, `src/modules/*`, `src/shared/*` | `fastify`, `@fastify/{cookie,cors,helmet}`, `argon2`, `jose`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `nodemailer`, `zod` |
| `@fr4m3/transcoder` | RabbitMQ `video.transcode` worker, lease manager, FFmpeg/`ffprobe` HLS arg builders, error classifier, concurrency semaphore | `apps/transcoder/src/{index,worker,lease,ffmpeg-processor,runner,concurrency}.ts` | `@fr4m3/messaging` + workspace packages |

---

## 2. Shared Infrastructure (`apps/api/src/shared/`)

### 2.1 Rate Limiter — Token Bucket
- **Files:** `apps/api/src/shared/rate-limiter.ts`, `rate-limiter.test.ts`
- **Algorithm:** Continuous **Token Bucket** (`capacity / windowSeconds` refill/sec, optional weighted `cost`, lossless eviction when `fullAtMs <= now`, backward clock-skew safe).
- **Used by:** `auth/` (flat `cost = 1` on register/login/refresh) and `uploads/` (weighted `cost = MiB requested` on session creation).
- **Future swap:** Milestone 3 replaces the in-memory adapter with an atomic Redis Lua token bucket behind the exact `RateLimiter` interface.
- **Note for transcoding:** FFmpeg execution uses `createConcurrencyLimiter` (work-conserving bounded semaphore) in `apps/transcoder/src/concurrency.ts`, not a fixed-rate leaky bucket. Leaky bucket is reserved for rate-limited third-party APIs (e.g., caption STT in M4).

### 2.2 Idempotency Helper
- **Files:** `apps/api/src/shared/idempotency.ts`
- **How it works:** Hashes request payload with SHA-256 and checks PostgreSQL `idempotency_keys`. Same key + same hash replays cached response; same key + different hash throws `409 IDEMPOTENCY_KEY_CONFLICT`.

### 2.3 Media Storage Providers (SOLID)
- **Files:**
  - `apps/api/src/shared/storage/storage-provider.ts` — base `MediaStorageProvider` port + segregated `MultipartUploadProvider` capability + `isMultipartProvider()` guard.
  - `apps/api/src/shared/storage/adapters/s3-storage-provider.ts` — S3-compatible multipart adapter (MinIO, Cloudflare R2, AWS S3).
  - `apps/api/src/shared/storage/adapters/cloudinary-storage-provider.ts` — Cloudinary direct signed-upload adapter (pure Node `crypto` SHA-1 signing + Admin API verification via `fetch`, zero SDK bloat).
  - `apps/api/src/shared/storage/index.ts` — `createMediaStorageProvider(config)` factory.
  - `apps/api/src/shared/storage/storage-provider.test.ts` — signature and contract tests.
- **SOLID mapping:**
  - **S (Single Responsibility):** One file per vendor adapter, one file for contracts, one factory.
  - **O (Open/Closed):** Adding a new provider (e.g., GCS, Backblaze B2, Supabase Storage) = add one adapter file + one factory branch; zero edits to `uploads/`.
  - **L (Liskov Substitution):** Every adapter fulfills `initiateUpload`, `completeUpload`, `abortUpload`, and `verifyAsset` with identical invariants.
  - **I (Interface Segregation):** Only multipart providers implement `presignParts` / `listUploadedParts`; Cloudinary never implements dead S3 stub methods.
  - **D (Dependency Inversion):** `uploads/` depends only on `MediaStorageProvider`, injected at startup (or faked in tests).
- **Provider note:** Switching `STORAGE_PROVIDER` between `s3` and `cloudinary` applies deployment-wide via `.env`. A mixed-provider deployment would add a `storage_provider` column to `uploads`/`videos`.

---

## 3. API Domain Modules (`apps/api/src/modules/`)

### 3.1 `auth` — Authentication, Sessions & RBAC
- **Files:** `index.ts`, `internal/{auth-service,password,tokens,cookies,middleware,routes}.ts`, `auth.test.ts`
- **Tables:** `users`, `refresh_tokens`
- **Public interface:** `{ plugin, requireAuth, requireRole, requireOriginCheck }`
- **Endpoints (`/api/v1/auth`):**
  - `POST /register` (`201`) — normalizes email, hashes password with Argon2id, forces `viewer` role, creates initial token family, sets scoped `HttpOnly` cookies.
  - `POST /login` (`200`) — timing-safe dummy verify on unknown email, generic `401 AUTH_INVALID_CREDENTIALS`, token-bucket limited.
  - `POST /refresh` (`200`) — CSRF `Origin` check, atomic conditional rotation (`WHERE id = ? AND revoked_at IS NULL`), reloads live role from DB.
  - `POST /logout` (`204`) — CSRF `Origin` check, idempotent full-family revocation, clears cookies.
  - `GET /me` (`200`) — protected by `requireAuth` (cookie or `Authorization: Bearer`).

```mermaid
sequenceDiagram
  participant C as Client
  participant A as Fastify auth
  participant DB as PostgreSQL

  C->>A: POST /auth/refresh (fr4m3_refresh cookie)
  A->>A: Origin check + SHA-256(token)
  A->>DB: Tx: lookup token_hash + user
  alt token already revoked OR race lost
    A->>DB: Revoke entire family_id & COMMIT
    A-->>C: 401 AUTH_TOKEN_REUSED (cookies cleared)
  else valid & unexpired
    A->>DB: Conditional revoke old + insert new in family_id
    A-->>C: 200 { user } + new HttpOnly cookies
  end
```

### 3.2 `admin` — Governance & Role Promotion (M1 slice)
- **Files:** `apps/api/src/modules/admin/index.ts`
- **Tables:** `users`, `audit_logs`
- **Guards:** `requireAuth` + `requireRole("admin")`
- **Endpoints (`/api/v1/admin`):**
  - `GET /users` — cursor-paginated user list with optional `role` filter.
  - `PATCH /users/:userId` — updates role (`viewer` → `uploader` / `admin`) and writes an `audit_logs` record (`user.role_updated`) in the same transaction.

### 3.3 `videos` — Metadata, Visibility & Deletion Start
- **Files:** `apps/api/src/modules/videos/index.ts`
- **Tables:** `videos`, `audit_logs`
- **Guards:** `requireAuth`; `POST /` also requires `uploader` or `admin`.
- **Endpoints (`/api/v1/videos`):**
  - `POST /` (`201`) — requires `consentConfirmed: true`; generates server-side `sourceObjectKey = originals/{videoId}/1/source`.
  - `GET /` (`200`) — cursor pagination; non-admins see `public` + owned videos (`unlisted` omitted from discovery listing).
  - `GET /:videoId` (`200`) — private unauthorized videos return `404 VIDEO_NOT_FOUND` (no existence leak).
  - `PATCH /:videoId` (`200`) — owner or `admin`.
  - `DELETE /:videoId` (`200`) — owner or `admin`; transitions to `deleting` (checked via `canTransitionVideoStatus`) + inserts `audit_logs` row atomically.

### 3.4 `uploads` — Provider-Agnostic Upload Pipeline
- **Files:** `apps/api/src/modules/uploads/index.ts`, `internal/uploads-service.ts`, `uploads.test.ts`
- **Tables:** `videos`, `uploads`, `jobs`, `outbox`, `idempotency_keys`
- **Dependencies:** `MediaStorageProvider` (S3/MinIO/R2 or Cloudinary), `RateLimiter` (weighted Token Bucket), `AuthModule`, `Database`.
- **Endpoints (`/api/v1/videos`):**
  - `POST /:videoId/uploads` (`201`) — weighted token-bucket check (`cost = MiB`), single-active-upload check, calls `storage.initiateUpload(...)`, returns either `multipart` (initial batch of presigned URLs) or `direct_signed` (Cloudinary upload URL + signed fields).
  - `POST /:videoId/uploads/:uploadId/parts/presign` (`200`) — multipart providers only (`400 UPLOAD_PROVIDER_MISMATCH` on Cloudinary).
  - `GET /:videoId/uploads/:uploadId` (`200`) — reconciles uploaded parts on multipart providers for resumable uploads.
  - `POST /:videoId/uploads/:uploadId/complete` (`200`) — idempotent (`Idempotency-Key` + `idempotency_keys` table), verifies asset via `storage.completeUpload(...)`, then in **one DB transaction** updates `uploads = completed`, `videos = processing`, inserts `jobs` (`type = "transcode", rendition = "all", version = 1`), and inserts `outbox` (`video.transcode.requested`).
  - `DELETE /:videoId/uploads/:uploadId` (`204`) — aborts session on provider + marks `aborted`.

```mermaid
flowchart LR
  Client -->|1. POST /uploads| API["uploads module"]
  API -->|2. initiateUpload| Storage["MediaStorageProvider"]
  Storage -.->|s3: presigned URLs| Client
  Storage -.->|cloudinary: signed fields| Client
  Client -->|3. Direct media transfer| Storage
  Client -->|4. POST /complete + Idempotency-Key| API
  API -->|5. verifyAsset| Storage
  API -->|6. Single DB tx| Tx["uploads=completed + videos=processing + jobs + outbox"]
```

---

## 4. Processing Pipeline, Relay & Notifications (Milestone 2)

```mermaid
flowchart LR
  Outbox["PostgreSQL outbox"] --> Relay["outbox-relay (SKIP LOCKED)"]
  Relay -->|"video.transcode"| RMQ["RabbitMQ fr4m3.jobs"]
  RMQ --> Worker["transcoder (lease + semaphore)"]
  Worker -->|"single DB tx: renditions + published + outbox"| Outbox
  Relay -->|"video.notify"| RMQ
  RMQ --> Notify["notifications consumer (processed_events)"]
  Notify --> SMTP["SMTP (nodemailer)"]
  Notify --> WH["Signed Outbound Webhook"]
  Ext["External pipeline / Cloudinary"] -->|"POST /api/v1/webhooks/processing (HMAC-SHA256)"| Outbox
```

### 4.1 `outbox-relay` (`apps/api/src/modules/outbox-relay/index.ts`)
- Claims unsent `outbox` rows via `FOR UPDATE SKIP LOCKED`, publishes persistent messages with RabbitMQ publisher confirms, and sets `sent_at` only after confirmation. Failed publishes stay unsent with `attempts` + `last_error` recorded.

### 4.2 `processing` (`apps/api/src/modules/processing/index.ts`)
- `GET /api/v1/videos/:videoId/processing` — returns durable video status, job attempts/errors, and verified `video_renditions` from PostgreSQL.

### 4.3 `notifications` (`apps/api/src/modules/notifications/`)
- **Files:** `index.ts`, `internal/{channel,dispatcher,signature}.ts`, `adapters/{smtp-notifier,webhook-notifier}.ts`, `notifications.test.ts`
- **SOLID:** `NotificationChannel` port (OCP/DIP) with independent SMTP (`nodemailer`) and signed HTTP Webhook (`HMAC-SHA256`) adapters.
- **Per-channel idempotency:** Tracks `(video-notifier:{channel}, eventId)` in `processed_events` so if SMTP succeeds and the webhook fails, retrying RabbitMQ skips SMTP (no duplicate email) and retries only the webhook.
- **Inbound webhook:** `POST /api/v1/webhooks/processing` verifies `X-FR4M3-Timestamp` + `X-FR4M3-Signature` (`timingSafeEqual`, 5-min replay window), updates video status, and enqueues the notification via `outbox`.

### 4.4 Transcoder Worker (`apps/transcoder/`)
- **Files:** `index.ts`, `worker.ts`, `lease.ts`, `ffmpeg-processor.ts`, `runner.ts`, `concurrency.ts`
- **Reliability:** Duplicate-safe DB check → atomic conditional lease claim + periodic heartbeat renewal (aborts on lost ownership) → bounded `createConcurrencyLimiter` → single-tx commit (`video_renditions` + `jobs=succeeded` + `videos=published` + `outbox` `video.processing.completed`; or terminal `failed` + `video.processing.failed`) → RabbitMQ ack **after** DB commit.
- **Retry ladder:** `video.transcode.retry.{30s,2m,10m}` → `jobs.dead-letter`; `video.notify.retry.{30s,2m}` → `jobs.dead-letter`.

---

## 5. Planned Modules (Not Yet Implemented)

| Module | Milestone | Planned Responsibility |
|---|---|---|
| `processing` SSE | M3 | `GET /videos/:videoId/events` (Redis Pub/Sub fan-out + DB recovery) |
| `playback` | M3–M4 | Short-lived playback tokens, `POST /heartbeat`, `GET /watch-progress` |
| `analytics` | M4 | Redpanda `watch.events` consumer → `processed_events` + `video_viewers_daily` + `video_stats_daily` |
| `captioner` | M4 | Optional async WebVTT worker (Leaky Bucket limiter if calling rate-limited STT API) |
