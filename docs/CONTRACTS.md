# Data Model, API & Event Contracts

---

## Part 1: PostgreSQL Data Model

### 1. Principles

- PostgreSQL (15+) is the durable source of truth.
- Use **UUIDv7** primary keys stored in `uuid` columns consistently across DB, API, and events.
- Store timestamps in UTC (`timestamptz`).
- Use explicit status enums or constrained text values.
- Add indexes for actual access patterns and validate with `EXPLAIN ANALYZE`.
- Enforce uniqueness and ownership invariants in the database where possible.

### 2. Core entities

#### `users`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | UUIDv7 |
| `email` | `citext` / `varchar` | Unique, normalized |
| `password_hash` | `text` | Argon2id |
| `role` | enum | `viewer`, `uploader`, `admin` |
| `created_at` / `updated_at` | `timestamptz` | |

#### `refresh_tokens`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | |
| `user_id` | `uuid` FK | |
| `token_hash` | `text` unique | Never store raw refresh token |
| `family_id` | `uuid` | Rotation family |
| `expires_at` | `timestamptz` | |
| `revoked_at` | `timestamptz` nullable | |
| `created_at` | `timestamptz` | |

Reuse of a rotated/revoked token revokes the relevant token family and triggers security logging.

#### `videos`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | |
| `owner_id` | `uuid` FK `users` | |
| `title` | `varchar` | |
| `description` | `text` nullable | |
| `visibility` | enum | `public`, `unlisted`, `private` (all authenticated in v1) |
| `status` | enum | `uploading`, `processing`, `published`, `failed`, `deleting`, `deleted` |
| `duration_seconds` | `integer` nullable | |
| `source_object_key` | `text` | Server-generated |
| `published_version` | `integer` nullable | |
| `created_at` / `updated_at` | `timestamptz` | |

Indexes: `(status, created_at DESC)`, `(owner_id, created_at DESC)`. Optional full-text index added with P2 search.

#### `uploads`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | Upload session |
| `video_id` | `uuid` FK | Only one active upload per video in v1 |
| `storage_upload_id` | `text` | Provider multipart upload ID |
| `object_key` | `text` unique | Server-generated |
| `expected_size` | `bigint` | |
| `completed_size` | `bigint` nullable | |
| `status` | enum | `initiated`, `uploading`, `completed`, `aborted`, `expired`, `failed` |
| `expires_at` | `timestamptz` | |
| `created_at` / `updated_at` | `timestamptz` | |

#### `upload_parts`

| Column | Type | Notes |
|---|---|---|
| `upload_id` | `uuid` FK | Composite PK `(upload_id, part_number)` |
| `part_number` | `integer` | |
| `etag` | `text` nullable | Provider ETag |
| `checksum` | `text` nullable | If supported |
| `size_bytes` | `bigint` nullable | |
| `status` | enum | `pending`, `uploaded` |
| `updated_at` | `timestamptz` | |

#### `jobs`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | |
| `video_id` | `uuid` FK | |
| `type` | enum | `transcode`, `caption`, `thumbnail` (P2 optional) |
| `rendition` | `varchar` nullable | `"all"` (default multi-output transcode), `"360"`, `"720"`, `"1080"`, or `NULL` |
| `version` | `integer` | Output version |
| `status` | enum | `queued`, `running`, `retrying`, `succeeded`, `failed`, `cancelled` |
| `attempts` / `max_attempts` | `integer` | |
| `locked_by` | `varchar` nullable | Worker identity |
| `lease_until` | `timestamptz` nullable | |
| `next_attempt_at` | `timestamptz` nullable | |
| `error_code` | `varchar` nullable | |
| `error_message` | `text` nullable | Sanitized |
| `created_at` / `updated_at` | `timestamptz` | |
| `started_at` / `finished_at` | `timestamptz` nullable | |

Unique logical job constraint (PostgreSQL 15+): `UNIQUE NULLS NOT DISTINCT (video_id, type, rendition, version)`.

Indexes: `(status, next_attempt_at)`, `(lease_until)`, `(video_id, created_at DESC)`.

#### `video_renditions`

Backs the atomic publication barrier by tracking every verified rendition output for a video version.

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | |
| `video_id` | `uuid` FK `videos` | |
| `version` | `integer` | |
| `rendition` | `varchar` | e.g. `360`, `720`, `1080` |
| `manifest_object_key` | `text` | e.g. `videos/{id}/{v}/720/index.m3u8` |
| `width` / `height` | `integer` | |
| `bitrate_kbps` | `integer` | |
| `segment_count` | `integer` | |
| `size_bytes` | `bigint` | |
| `status` | enum | `ready`, `failed` |
| `created_at` | `timestamptz` | |

Unique constraint: `(video_id, version, rendition)`.

#### `outbox`

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | Event/message ID |
| `aggregate_type` | `varchar` | e.g. `video` |
| `aggregate_id` | `uuid` | |
| `event_type` | `varchar` | |
| `payload` | `jsonb` | Versioned envelope |
| `created_at` | `timestamptz` | |
| `sent_at` | `timestamptz` nullable | |
| `attempts` | `integer` | |
| `last_error` | `text` nullable | |

Partial index on unsent records: `WHERE sent_at IS NULL`.

#### `idempotency_keys`

Backs the `Idempotency-Key` API header for retryable mutations.

| Column | Type | Notes |
|---|---|---|
| `user_id` | `uuid` FK `users` | Composite PK `(user_id, route, idempotency_key)` |
| `route` | `varchar` | Normalized method + route template |
| `idempotency_key` | `varchar` | Client-supplied key |
| `request_hash` | `text` | Detects mismatched retries |
| `response_status` | `integer` | Cached HTTP status |
| `response_body` | `jsonb` | Cached response payload |
| `expires_at` | `timestamptz` | Cleanup TTL (e.g. 24–72h) |
| `created_at` | `timestamptz` | |

#### `audit_logs`

Backs audited administrative operations (role changes, manual job retries, deletions).

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | |
| `actor_id` | `uuid` FK `users` | |
| `action` | `varchar` | e.g. `job.retry`, `user.role_updated`, `video.deleted` |
| `target_type` | `varchar` | `user`, `video`, `job` |
| `target_id` | `uuid` | |
| `metadata` | `jsonb` | Sanitized context (no secrets/URLs) |
| `trace_id` | `uuid` nullable | |
| `created_at` | `timestamptz` | |

Index: `(target_type, target_id, created_at DESC)`, `(actor_id, created_at DESC)`.

#### `processed_events`

| Column | Type | Notes |
|---|---|---|
| `consumer_name` | `varchar` | Composite PK `(consumer_name, event_id)` |
| `event_id` | `uuid` | |
| `processed_at` | `timestamptz` | |

#### `watch_progress`

| Column | Type | Notes |
|---|---|---|
| `user_id` | `uuid` FK | Composite PK `(user_id, video_id)` |
| `video_id` | `uuid` FK | |
| `position_seconds` | `integer` | |
| `updated_at` | `timestamptz` | |

#### `video_stats_daily` & `video_viewers_daily`

`video_stats_daily`: PK `(video_id, day)` — `views` (`bigint`), `watch_seconds` (`bigint`), `unique_viewers` (`bigint`), `updated_at` (`timestamptz`).

`video_viewers_daily`: PK `(video_id, day, user_id)` — `first_seen_at` (`timestamptz`). Inserting `ON CONFLICT DO NOTHING` in the same transaction as `processed_events` allows exact, replay-safe `unique_viewers` increments in v1 (swap to HyperLogLog later only if scale warrants it).

### 3. Relationships

```mermaid
erDiagram
  USERS ||--o{ VIDEOS : owns
  USERS ||--o{ REFRESH_TOKENS : has
  USERS ||--o{ AUDIT_LOGS : performs
  VIDEOS ||--o{ UPLOADS : has
  UPLOADS ||--o{ UPLOAD_PARTS : contains
  VIDEOS ||--o{ JOBS : schedules
  VIDEOS ||--o{ VIDEO_RENDITIONS : publishes
  VIDEOS ||--o{ WATCH_PROGRESS : tracks
  VIDEOS ||--o{ VIDEO_STATS_DAILY : aggregates
```

### 4. Data lifecycle & consistency rules

- **Lifecycle:** Abort abandoned multipart uploads after 24h (configurable). Propose deleting originals 7 days after successful publication (confirm product/legal needs first). Deleted video: revoke playback immediately → `deleting` → delete objects → `deleted`. Prune sent `outbox` rows after 30 days and expired `idempotency_keys` after 24–72h. Retain `processed_events` longer than max replay window. Redpanda `watch.events` initial retention: 7 days.
- **Consistency:** Video cannot become `published` until required `video_renditions` and jobs succeed and verification passes. Job success and rendition metadata commit together. Outbox row and job/video state commit together. Event consumer writes `processed_events`, `video_viewers_daily` (if new), and projection updates in one transaction. Playback auth never relies solely on a stale cache entry.

---

## Part 2: REST API Specification

- **Base path:** `/api/v1` · **Format:** JSON over HTTPS
- **Authentication:** `HttpOnly`, `SameSite=Lax`, `Secure` (prod) cookies (`fr4m3_access` scoped to `/`, `fr4m3_refresh` scoped strictly to `/api/v1/auth`), with `Authorization: Bearer <token>` fallback for API/CLI clients. CSRF protected via `Origin` / `Sec-Fetch-Site` checks on cookie-authenticated unsafe auth routes.
- **Contract source:** Zod schemas and generated OpenAPI specification.
- **Conventions:** UUIDv7 identifiers, UTC ISO-8601 timestamps, cursor pagination, validated inputs, consistent error envelope with `traceId`, `Idempotency-Key` required for retryable unsafe mutations.

### 5. Endpoints

#### Authentication
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/auth/register` | Register `viewer` account (role upgrade to `uploader` is admin-managed in v1) |
| `POST` | `/auth/login` | Authenticate |
| `POST` | `/auth/refresh` | Rotate refresh token |
| `POST` | `/auth/logout` | Revoke session/token family |
| `GET` | `/auth/me` | Current user |

#### Videos
| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/videos` | `uploader` | Create video metadata |
| `GET` | `/videos` | authenticated | List visible videos |
| `GET` | `/videos/:videoId` | authorized viewer | Read video details |
| `PATCH` | `/videos/:videoId` | owner / `admin` | Update metadata/visibility |
| `DELETE` | `/videos/:videoId` | owner / `admin` | Begin deletion |
| `GET` | `/videos/:videoId/stats` | owner / `admin` | Read aggregate analytics |

#### Uploads
| Method | Path | Role | Purpose |
|---|---|---|---|
| `POST` | `/videos/:videoId/uploads` | owner | Create multipart upload session (returns initial batch of presigned part URLs) |
| `POST` | `/videos/:videoId/uploads/:uploadId/parts/presign` | owner | Issue presigned URLs for a requested batch of part numbers (avoids ~205 URLs in one response) |
| `GET` | `/videos/:videoId/uploads/:uploadId` | owner | Reconcile uploaded parts |
| `POST` | `/videos/:videoId/uploads/:uploadId/complete` | owner | Idempotent complete & enqueue processing |
| `DELETE` | `/videos/:videoId/uploads/:uploadId` | owner | Abort upload |

Start response example — S3/MinIO/R2 multipart (`strategy: "multipart"`; never persist or log presigned URLs):
```json
{
  "uploadId": "0194b7d2-8a40-7c1e-9a21-000000000001",
  "provider": "s3",
  "strategy": "multipart",
  "partSizeBytes": 10485760,
  "totalParts": 120,
  "expiresAt": "2026-12-27T10:00:00Z",
  "parts": [
    { "partNumber": 1, "url": "https://presigned.example/..." }
  ]
}
```

Start response example — Cloudinary free tier (`strategy: "direct_signed"`):
```json
{
  "uploadId": "0194b7d2-8a40-7c1e-9a21-000000000001",
  "provider": "cloudinary",
  "strategy": "direct_signed",
  "expiresAt": "2026-12-27T10:00:00Z",
  "uploadUrl": "https://api.cloudinary.com/v1_1/<cloudName>/video/upload",
  "fields": {
    "api_key": "...",
    "public_id": "fr4m3/originals/<videoId>/1/source",
    "signature": "<sha1-hex>",
    "timestamp": "1798276543",
    "type": "authenticated"
  }
}
```

Completion request (discriminated union on `strategy`):
```json
{
  "strategy": "multipart",
  "parts": [
    { "partNumber": 1, "etag": "\"provider-etag\"" },
    { "partNumber": 2, "etag": "\"provider-etag\"" }
  ]
}
```
```json
{
  "strategy": "direct_signed"
}
```

#### Processing status (SSE)
| Method | Path | Purpose |
|---|---|---|
| `GET` | `/videos/:videoId/processing` | Read durable processing state from PostgreSQL |
| `GET` | `/videos/:videoId/events` | SSE progress stream (`Last-Event-ID` supported; sends durable state on connect; Redis Pub/Sub is transient only) |

```text
event: processing.progress
id: 0194b7d2-9012-7b3a-8c11-000000000002
data: {"videoId":"...","jobId":"...","stage":"transcoding","percent":42}
```

#### Playback & watch progress
| Method | Path | Purpose |
|---|---|---|
| `POST` | `/videos/:videoId/playback` | Authorize and return tokenized manifest URL |
| `POST` | `/videos/:videoId/heartbeat` | Ingest watch heartbeat (bounded telemetry, not trusted for billing/security) |
| `GET` | `/videos/:videoId/watch-progress` | Read viewer's resume position |

Heartbeat example:
```json
{
  "eventId": "0194b7d2-9200-7d10-8a44-000000000003",
  "sessionId": "0194b7d2-9100-7d10-8a44-000000000004",
  "positionSeconds": 340,
  "watchedSeconds": 15,
  "occurredAt": "2026-12-26T10:00:00Z"
}
```

#### Administration & health
| Method | Path | Role | Purpose |
|---|---|---|---|
| `GET` | `/admin/users` | `admin` | List users |
| `PATCH` | `/admin/users/:userId` | `admin` | Change role/status (audited) |
| `GET` | `/admin/jobs` | `admin` | Inspect failed/stuck jobs |
| `POST` | `/admin/jobs/:jobId/retry` | `admin` | Audited retry |
| `GET` | `/admin/health/queues` | `admin` / operator | Queue health summary |
| `POST` | `/webhooks/processing` | HMAC-SHA256 | Inbound processing completion/failure webhook (`X-FR4M3-Timestamp`, `X-FR4M3-Signature`, 5-min replay window) |
| `GET` | `/health/live` | public | Process liveness (do not fail on temporary downstream outage) |
| `GET` | `/health/ready` | public | Dependency readiness (`postgres`, `rabbitmq`) |

### 6. Error format & codes

```json
{
  "error": {
    "code": "UPLOAD_TOO_LARGE",
    "message": "The upload exceeds the configured size limit.",
    "traceId": "0194b7d2-9999-7f00-8000-000000000005",
    "details": {}
  }
}
```

Status codes: `400`, `401`, `403`, `404`, `409`, `413`, `415`, `422`, `429`, `500`, `503`.

Error codes: `VALIDATION_ERROR`, `EMAIL_ALREADY_EXISTS`, `AUTH_REQUIRED`, `AUTH_INVALID_CREDENTIALS`, `AUTH_TOKEN_INVALID`, `AUTH_TOKEN_EXPIRED`, `AUTH_TOKEN_REUSED`, `FORBIDDEN`, `USER_NOT_FOUND`, `VIDEO_NOT_FOUND`, `UPLOAD_NOT_FOUND`, `UPLOAD_EXPIRED`, `UPLOAD_ALREADY_ACTIVE`, `UPLOAD_TOO_LARGE`, `UPLOAD_PART_MISMATCH`, `UPLOAD_PROVIDER_MISMATCH`, `IDEMPOTENCY_KEY_CONFLICT`, `INVALID_STATE_TRANSITION`, `INVALID_WEBHOOK_SIGNATURE`, `UNSUPPORTED_MEDIA`, `VIDEO_NOT_READY`, `PLAYBACK_TOKEN_INVALID`, `RATE_LIMITED`, `DEPENDENCY_UNAVAILABLE`, `INTERNAL_ERROR`.

---

## Part 3: Messaging and Event Contracts

### 7. Broker responsibilities & envelope

| System | Purpose | Delivery model |
|---|---|---|
| RabbitMQ | Work/task dispatch | At-least-once, manual ack |
| Redpanda (Kafka API) | Durable event stream and replay | Consumer groups, offsets |

Do not send the same workload to both brokers without a clear requirement. All messages carry a versioned envelope with correlation and W3C `traceparent` headers:

```json
{
  "messageId": "0194b7d2-a000-7000-8000-000000000006",
  "messageType": "video.transcode.requested",
  "schemaVersion": 1,
  "occurredAt": "2026-12-26T10:00:00Z",
  "traceparent": "00-...",
  "correlationId": "0194b7d2-a000-7000-8000-000000000007",
  "payload": {}
}
```

### 8. RabbitMQ queues & consumer rules

Exchanges: `fr4m3.jobs` (direct, durable) and `fr4m3.dlx` (direct, durable).

Queues (implemented in `@fr4m3/messaging`):
- `video.transcode`
- `video.transcode.retry.30s`, `video.transcode.retry.2m`, `video.transcode.retry.10m`
- `video.notify` (completion/failure alerts → SMTP + signed outbound webhook)
- `video.notify.retry.30s`, `video.notify.retry.2m`
- `video.caption` (P1, planned)
- `video.thumbnail` (P2 optional, planned)
- `jobs.dead-letter`

Event-to-queue routing (`outbox.event_type`):
- `video.transcode.requested` → `video.transcode`
- `video.processing.completed` → `video.notify`
- `video.processing.failed` → `video.notify`

Transcode job payload:
```json
{
  "jobId": "uuid",
  "videoId": "uuid",
  "type": "transcode",
  "rendition": "all",
  "version": 1,
  "sourceObjectKey": "originals/...",
  "traceId": "uuid"
}
```

Consumer rules:
1. Validate envelope and payload.
2. Load job row from PostgreSQL; if already `succeeded`, acknowledge duplicate.
3. If another worker holds an unexpired lease, delay/requeue safely.
4. Claim/renew lease using conditional DB update.
5. Execute idempotently using deterministic object keys.
6. Commit `video_renditions` metadata and job state (and publish video when barrier met).
7. Acknowledge **only after** durable commit.
8. Transient errors: record attempt and schedule retry. Permanent/exhausted errors: mark `failed` and dead-letter with diagnostics.

### 9. Redpanda topics, watch events & offsets

Initial topic: **`watch.events`**, keyed by `videoId` (preserves per-video partition ordering; watch out for hot partitions and plan partition increases as migrations). Do not pre-create unused future topics (`video.lifecycle.events`, `upload.lifecycle.events`, `platform.audit.events`) before a consumer exists.

```json
{
  "eventId": "uuid",
  "eventType": "video.heartbeat",
  "schemaVersion": 1,
  "occurredAt": "2026-12-26T10:00:00Z",
  "userId": "uuid",
  "videoId": "uuid",
  "sessionId": "uuid",
  "positionSeconds": 340,
  "watchedSeconds": 15,
  "client": { "platform": "web", "playerVersion": "1.0.0" }
}
```

Consumer processing (at-least-once transport, idempotent effects):
1. Read event and begin DB transaction.
2. Insert `(consumer_name, event_id)` into `processed_events`; if duplicate, skip updates.
3. Insert `(video_id, day, user_id)` into `video_viewers_daily` (`ON CONFLICT DO NOTHING`) to track `unique_viewers`.
4. Update `watch_progress` / `video_stats_daily`.
5. Commit DB transaction.
6. Commit Redpanda/Kafka offset **only after** successful DB commit.

### 10. Schema evolution

Prefer additive optional fields; never silently change existing field meaning/type; increment `schemaVersion` for breaking changes; tolerate unknown fields in consumers; keep producer/consumer compatibility tests; document deprecation windows.
