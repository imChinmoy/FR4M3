# API Domain Modules

Each folder added here under `apps/api/src/modules/` is a **deep module** (see `codebase-design` skill): one `index.ts` public interface mounted into `/api/v1`, with internal logic hidden inside subfolders.

| Module | Milestone | Owns |
|---|---|---|
| `auth/` | M1 | Argon2id password hashing, access tokens, rotating refresh-token families, reuse detection, `requireAuth` / `requireRole` guards |
| `videos/` | M1 | Video CRUD, visibility checks, owner/admin authorization |
| `uploads/` | M1 | Multipart upload session lifecycle, batched presigning, part reconciliation, idempotent completion + transactional outbox insert |
| `processing/` | M2–M3 | `GET /videos/:videoId/processing` durable state, `GET /videos/:videoId/events` SSE stream |
| `playback/` | M3–M4 | Short-lived playback token issuance, `POST /heartbeat` ingestion, `GET /watch-progress` resume reads |
| `admin/` | M1–M4 | Audited role changes, failed/stuck job inspection, audited retries, queue health |
| `outbox-relay/` | M2 | Claims unsent `outbox` rows via `FOR UPDATE SKIP LOCKED`, publishes with confirms, marks sent (runs in-process initially; extractable later) |

**Seam rule:** Do not add repository wrappers around Drizzle when Postgres/Testcontainers can run directly. Introduce a port/adapter seam only where two adapters genuinely exist (e.g., object storage: S3/MinIO vs in-memory fake; broker: RabbitMQ vs in-memory fake; event stream: Redpanda vs in-memory fake).
