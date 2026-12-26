# FR4M3 — Complete Workflow & How It Works

A simple, structured walkthrough of **how FR4M3 works** from end to end: user flows, data flow, network flow, state transitions, and failure recovery.

> **Legend:** `✅ Implemented` · `⏳ Upcoming (M3–M4)`

---

## 1. How FR4M3 Works in 60 Seconds

Think of FR4M3 as a **reliable postal system for large lecture videos**:

1. **The API is the front desk** — it handles accounts, permissions, video details, and hands out secure upload passes. It **never** carries giant video files itself.
2. **Storage is the vault** — the browser/client uploads the raw video **directly** to private storage (MinIO/S3/R2 multipart **or** Cloudinary free-tier signed upload).
3. **PostgreSQL is the ledger** — every user, video, job, rendition, audit event, and pending message ("outbox") is recorded here first inside transactions.
4. **The Outbox Relay is the mail carrier** — it reads unsent rows from PostgreSQL and delivers them safely to RabbitMQ.
5. **RabbitMQ is the sorting office** — it routes work to background workers (`video.transcode`) and finish notifications (`video.notify`), with automatic retry lanes and a dead-letter bin (`jobs.dead-letter`).
6. **The Transcoder is the workshop** — it locks a job with a renewable lease, converts the video into aligned HLS streams, marks it `published` atomically, and queues a finish notification.
7. **Notifications are the doorbell** — when processing finishes (or fails permanently), the owner gets an **SMTP email** and/or a **signed HTTP webhook**—never duplicated on retry.

---

## 2. User Flows

### 2.1 Viewer (Student) Flow
1. Registers (`POST /api/v1/auth/register` → always assigned `viewer` role) or logs in (`POST /api/v1/auth/login`). ✅
2. Browses visible recordings (`GET /api/v1/videos` — sees `public` + own videos). ✅
3. Opens a video (`GET /api/v1/videos/:videoId` — private videos return `404` to non-owners). ✅
4. Checks processing status (`GET /api/v1/videos/:videoId/processing`). ✅
5. Requests a short-lived playback token & streams HLS via CDN (`POST /api/v1/videos/:videoId/playback`). ⏳ M3
6. Sends periodic watch heartbeats and resumes later (`POST /heartbeat`, `GET /watch-progress`). ⏳ M4

### 2.2 Uploader (Faculty / Organizer) Flow
1. Logs in as an `uploader` (promoted by an `admin`). ✅
2. Creates a video record with title, description, visibility, and **consent confirmation** (`POST /api/v1/videos`). ✅
3. Requests an upload session (`POST /api/v1/videos/:videoId/uploads`). ✅
   - **If S3/MinIO/R2:** gets presigned multipart part URLs (`POST .../parts/presign` for more batches, `GET .../uploads/:uploadId` to resume).
   - **If Cloudinary:** gets a `uploadUrl` + HMAC/SHA-1 signed form fields.
4. Uploads the video **directly to storage** (bypassing the API). ✅
5. Calls `POST /api/v1/videos/:videoId/uploads/:uploadId/complete` with an `Idempotency-Key`. ✅
6. Polls `GET /api/v1/videos/:videoId/processing` ✅ *(live SSE stream `GET .../events` ⏳ M3)*.
7. Receives **SMTP email and/or webhook notification** when the video is `published` or terminally `failed`. ✅

### 2.3 Administrator Flow
1. Lists users (`GET /api/v1/admin/users`) and promotes a `viewer` to `uploader` (`PATCH /api/v1/admin/users/:userId`, audited in `audit_logs`). ✅
2. Deletes offending/expired content (`DELETE /api/v1/videos/:videoId` → marks `deleting` + logs audit event). ✅
3. Inspects failed/stuck jobs (`GET /api/v1/admin/jobs`) and triggers audited retries (`POST /api/v1/admin/jobs/:jobId/retry`). ⏳ M3

### 2.4 Operator Flow
1. Monitors `/health/live` (process alive) and `/health/ready` (`postgres` + `rabbitmq`). ✅
2. Watches RabbitMQ queues (`video.transcode`, `video.notify`, `jobs.dead-letter`), logs (`traceId`), and backups. ✅ / ⏳ M6
3. Uses runbooks in [OPERATIONS.md](OPERATIONS.md#part-4-operational-runbooks) for DLQ jobs, backlogs, worker outages, DB restores, and deletions.

---

## 3. End-to-End Lifecycle Flow

```mermaid
flowchart TD
  Start([1. User registers / logs in]) --> Role{Role?}
  Role -->|viewer| Browse[Browse & watch videos]
  Role -->|admin promotes to uploader| CreateVid[2. POST /videos - status: uploading]
  CreateVid --> StartUp[3. POST /uploads - weighted Token Bucket check]
  StartUp --> Provider{STORAGE_PROVIDER}
  Provider -->|s3| S3Flow[Client uploads chunks directly to MinIO / R2 / S3]
  Provider -->|cloudinary| CldFlow[Client posts signed form directly to Cloudinary]
  S3Flow --> Complete[4. POST /complete + Idempotency-Key]
  CldFlow --> Complete
  Complete --> Verify[5. API verifies asset exists & checks size limit]
  Verify --> Tx1["6. Single DB tx: upload=completed, video=processing, job=queued, outbox(transcode)"]
  Tx1 --> Relay1[7. Outbox Relay claims row & publishes to RabbitMQ video.transcode]
  Relay1 --> Worker[8. Transcoder claims lease + runs bounded FFmpeg job]
  Worker -->|Success| Tx2["9a. Single DB tx: video_renditions + job=succeeded + video=published + outbox(completed)"]
  Worker -->|Transient error| Retry["9b. job=retrying → retry queue (30s / 2m / 10m)"]
  Retry --> Worker
  Worker -->|Permanent / attempts exhausted| Tx3["9c. Single DB tx: job=failed + video=failed + outbox(failed)"]
  Tx2 --> Relay2[10. Outbox Relay publishes to RabbitMQ video.notify]
  Tx3 --> Relay2
  Relay2 --> Notify["11. Notification consumer checks processed_events per channel"]
  Notify --> SMTP[Send SMTP Email]
  Notify --> WH[Send Signed HMAC-SHA256 Webhook]
```

*(Note: an external pipeline like Cloudinary can also call **`POST /api/v1/webhooks/processing`** with a valid HMAC-SHA256 signature to jump directly to step 9 → 10 → 11!)*

---

## 4. Data Flow (What Gets Written & Where)

| Step | Action | PostgreSQL Tables Written | Storage / Broker Payload |
|---|---|---|---|
| **1. Register** | Create user & session | `users` (`role='viewer'`), `refresh_tokens` (SHA-256 `token_hash` + `family_id`) | Cookies: `fr4m3_access` (`/`), `fr4m3_refresh` (`/api/v1/auth`) |
| **2. Promote** | Admin changes role | `users.role`, `audit_logs` (`user.role_updated`) | — |
| **3. Create video** | Register metadata | `videos` (`status='uploading'`, server-generated `source_object_key`) | — |
| **4. Start upload** | Create upload pass | `uploads` (`status='initiated'`, `storage_upload_id`, `expires_at`) | S3 multipart ID + presigned URLs **OR** Cloudinary `public_id` + SHA-1 signature |
| **5. Upload bytes** | Direct client transfer | *(reconcile updates `uploads.status='uploading'` on S3)* | Raw video written to `originals/{videoId}/1/source` (or Cloudinary folder) |
| **6. Complete** | Idempotent finalize | `uploads='completed'`, `videos='processing'`, `jobs='queued'`, `outbox` (`video.transcode.requested`), `idempotency_keys` | All committed in **one transaction** |
| **7. Relay → Queue** | Dispatch work | `outbox.sent_at = now()`, `attempts += 1` | Persistent RabbitMQ msg on `fr4m3.jobs` → `video.transcode` (W3C `traceparent`) |
| **8. Claim lease** | Start processing | `jobs`: `status='running'`, `locked_by`, `lease_until`, `attempts += 1` | Renewed every 30s while running |
| **9. Finish** | Publish or fail | `video_renditions`, `jobs='succeeded'`, `videos='published'` + `published_version`, `outbox` (`video.processing.completed` or `failed`) | HLS outputs at `videos/{videoId}/{v}/...` (`master.m3u8` written last) |
| **10. Notify** | Deliver alerts | `processed_events` (`video-notifier:smtp`, `video-notifier:webhook`) | SMTP email via `nodemailer` + HTTP POST signed with `HMAC-SHA256` |
| **11. Delete** | Soft + hard delete | `videos='deleting'`, `audit_logs` (`video.delete_requested`) | Object cleanup + CDN purge (blocks new playback immediately) |

### Core State Machines

```mermaid
stateDiagram-v2
  direction LR
  state "Video Status" as V {
    [*] --> uploading
    uploading --> processing: upload completed
    uploading --> failed: expired / invalid
    processing --> published: all renditions ready
    processing --> failed: terminal error
    published --> deleting: owner / admin delete
    failed --> deleting: owner / admin delete
    deleting --> deleted: cleanup complete
  }
```

```mermaid
stateDiagram-v2
  direction LR
  state "Job Status" as J {
    [*] --> queued
    queued --> running: lease claimed
    running --> succeeded: outputs committed
    running --> retrying: transient error
    retrying --> queued: retry TTL expires
    running --> failed: permanent / exhausted
    failed --> queued: audited admin retry
    queued --> cancelled: admin cancel
  }
```

---

## 5. Network Flow (Who Talks to Whom & Over What)

```mermaid
flowchart TB
  subgraph Client["Client (Browser / CLI)"]
    C[App / curl]
  end

  subgraph Edge["Public / Edge Boundary"]
    API["FR4M3 API\nFastify 5 · :3000"]
    CDN["CDN + Edge Auth (M3)\nHTTPS :443"]
  end

  subgraph Private["Private Backend Network (Docker Compose / k3s)"]
    PG[("PostgreSQL 16\nTCP :5432")]
    RD[("Redis 7 (M3)\nTCP :6379")]
    MQ["RabbitMQ 3.13\nAMQP :5672 · UI :15672"]
    TR["Transcoder Worker\n(no public port)"]
  end

  subgraph External["Object Storage & Notifications"]
    S3["MinIO (:9000) / R2 / S3\nor Cloudinary API (HTTPS)"]
    SMTP["SMTP Server\nTLS :587 / :465"]
    WH["External Webhook\nHTTPS POST"]
  end

  C -- "JSON + HttpOnly Cookies / Bearer\n(small payloads <= 1 MiB)" --> API
  C -- "DIRECT binary upload (presigned PUT or signed POST)\nNEVER passes through API" --> S3
  C -. "DIRECT HLS playback + short-lived token (M3)" .-> CDN
  CDN -. "Private origin fetch" .-> S3

  API -- "SQL (pg pool)" --> PG
  API -. "Cache / Rate limit / SSE (M3)" .-> RD
  API -- "AMQP ConfirmChannel (outbox + notify)" --> MQ
  API -- "Initiate / Verify / Abort (metadata only)" --> S3
  API -- "SMTP email" --> SMTP
  API -- "HMAC-SHA256 POST" --> WH

  MQ -- "AMQP consume (prefetch bounded)" --> TR
  TR -- "Lease & publish tx (SQL)" --> PG
  TR -- "Download source / Upload HLS" --> S3
  WH -- "Inbound HMAC POST /api/v1/webhooks/processing" --> API
```

### Key Network Security Boundaries
- **No media bytes through API:** Body limit is strictly **1 MiB** (`apps/api/src/app.ts`). Large video files go directly Client ↔ Storage.
- **Scoped cookies:** `fr4m3_access` (`Path=/`, 15 min) and `fr4m3_refresh` (`Path=/api/v1/auth`, 7 days) are both `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- **Refresh cookie isolation:** Because `Path=/api/v1/auth`, the refresh token is never sent on video or playback calls.
- **CSRF protection:** `Origin` and `Sec-Fetch-Site` checks run on cookie-authenticated mutations (`/auth/refresh`, `/auth/logout`).
- **Webhook authenticity:** Both inbound and outbound webhooks carry `X-FR4M3-Timestamp` and `X-FR4M3-Signature: sha256=<hmac>` verified with constant-time comparison and a **5-minute replay window**.
- **No exposed secrets in logs:** `@fr4m3/logger` automatically redacts passwords, tokens, secrets, cookies, and presigned URL signatures.

---

## 6. Reliability & Failure Flows (Plain English)

| What breaks? | What happens automatically? | Data / alert outcome |
|---|---|---|
| User clicks "Complete" twice | `idempotency_keys` returns the exact cached response (same payload) or `409` (different payload) | **1** job, **1** outbox row |
| RabbitMQ is down after upload finishes | Upload still commits to PostgreSQL; `outbox.sent_at` stays `NULL` | Outbox relay retries until broker returns; **0** lost jobs |
| Same RabbitMQ job arrives twice | Transcoder checks `jobs.status` in DB — sees `succeeded` and acks immediately | **1** publish outcome |
| Worker crashes mid-FFmpeg | Lease expires (`lease_until < now()`); another worker reclaims & retries | Job recovers without manual DB edits |
| Transient error during transcode | `jobs.status = 'retrying'`; routed to TTL ladder (`30s` → `2m` → `10m`) | Exhausted attempts → `jobs.dead-letter` + owner notified |
| SMTP succeeds, webhook times out | `processed_events` already recorded `video-notifier:smtp` | Retry skips SMTP (**no duplicate email**) and retries webhook only |
| Stolen refresh token is replayed | Conditional DB update sees token already revoked | **Entire token family revoked**, user forced to re-login, `AUTH_TOKEN_REUSED` logged |
| Brute-force login spike | Token Bucket rejects excess requests with `429` + `retry-after` | API stays responsive |

---

## 7. Quick Glossary

- **Transactional Outbox:** Writing the database update *and* the "message to send" in the **same transaction**, so they either both succeed or both roll back.
- **Job Lease:** A temporary database lock (`locked_by` + `lease_until`) proving one worker owns a job; if the worker dies, the lock expires so another worker can take over.
- **Token Bucket:** Rate limiter that allows short natural bursts while enforcing a smooth sustained refill rate (used flat for auth, weighted by MiB for uploads).
- **Concurrency Semaphore:** Caps how many heavy FFmpeg jobs run at once on a worker—pulls the next job only when a slot frees up.
- **Idempotency Key:** A client-provided header (`Idempotency-Key`) guaranteeing retried requests produce the same effect only once.
- **Dead-Letter Queue (`jobs.dead-letter`):** Holding pen for messages that failed permanently or exhausted retries, preserving diagnostics for operators.
- **HMAC Webhook:** An HTTP callback signed with a shared secret + timestamp so the receiver knows the request is genuine and not replayed.

---

### Where to go next
- Set up locally: [SETUP_GUIDE.md](SETUP_GUIDE.md)
- Inspect exact files & dependencies per module: [PLAYBOOK.md](PLAYBOOK.md)
- Check API payloads, schemas & error codes: [CONTRACTS.md](CONTRACTS.md)
