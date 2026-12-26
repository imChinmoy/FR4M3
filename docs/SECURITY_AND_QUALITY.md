# Security, Privacy, Testing & Engineering Evidence

---

## Part 1: Security and Privacy

### 1. Threat model

| Threat | Mitigation |
|---|---|
| Credential stuffing / brute force | Argon2id, login rate limits, generic auth errors |
| Refresh token theft | Rotation, hashed storage, reuse detection, family revocation |
| CSRF | `SameSite` cookies, `Origin` validation, CSRF token where needed |
| Broken object-level authorization | Ownership/role checks on every object route |
| Presigned URL leakage | Short expiry, never log URLs, narrow method/object scope |
| Malicious media | `ffprobe` validation, isolated worker, resource limits |
| Command injection | FFmpeg spawn with argument array; no shell |
| Decompression/resource bomb | File size, duration, dimensions, CPU/memory/time limits |
| Private content link sharing | Scoped short-lived token; disclose limitations |
| Public bucket exposure | Private bucket and least-privilege credentials |
| SSRF from media metadata/URLs | Do not fetch arbitrary remote media URLs in workers |
| Dependency compromise | Lockfile, audit, image scan, secret scan |
| Secret leakage | Environment/secret manager; no secrets in git or logs |
| Admin misuse | RBAC, `audit_logs`, least privilege |

### 2. Authentication & authorization

- **Passwords:** Argon2id tuned for deployment hardware.
- **Sessions:** Short-lived access tokens, rotating refresh tokens (hashes only in DB), reuse detection revoking the token family. Cookies set `HttpOnly`, `Secure` (prod), appropriate `SameSite` + CSRF policy.
- **Roles:** `viewer` (default on registration), `uploader` (admin-granted in v1; viewer + manage owned videos), `admin` (audited administrative actions). Every endpoint checks role and resource ownership—UI hiding is not authz.
- **Visibility (all require auth in v1):**
  - `public`: authenticated users.
  - `unlisted`: restricted discoverability; still requires auth and valid authorization.
  - `private`: owner and admin only.

### 3. Upload, worker & playback security

- **Uploads:** Enforce size/duration/media limits; server-generated object keys; never trust client filename/MIME; verify completed multipart object; restrict presigned URL method/object/expiry; rate-limit per user/IP; abort abandoned uploads.
- **Worker isolation:** Non-root container, read-only root FS where possible, dedicated temp dir with quota, CPU/memory/PID/time limits, restricted network egress, no shell interpolation, minimal storage IAM, no Docker socket or host mount, delete temp source after job completion.
- **Playback & CDN:** Private bucket with restricted CDN origin credentials. Edge validates token signature, expiry, video scope, and visibility *before* serving cached content. Normalize cache key only after authz passes; never cache auth failures. Signed URLs are not DRM.

### 4. Privacy, retention & verification

- Collect only account and playback telemetry needed for features; require uploader consent to publish; disclose external transcription providers if enabled; provide deletion workflows; keep emails, tokens, and signed URLs out of logs.
- CI/periodic verification: dependency/container scans, secret scanning, authz tests for every role/ownership boundary, expired/altered/wrong-video/revoked playback token tests, upload abuse tests, and IAM/bucket policy reviews.

---

## Part 2: Testing Strategy & Proof Scenarios

### 5. Test pyramid

| Level | Tools | Focus |
|---|---|---|
| Unit | Vitest | State transitions, validation, token/HMAC logic, Token Bucket, concurrency semaphore, FFmpeg arg builders |
| Integration (live local Compose) | Vitest + Docker Compose | PostgreSQL (auth, admin, videos, uploads, idempotency, outbox), RabbitMQ (`video.transcode`, `video.notify`), MinIO S3 multipart |
| API | Fastify `app.inject()` | Authentication, RBAC, CSRF, validation, error contracts, inbound webhooks |
| E2E (planned) | Playwright | Browser upload-to-playback and viewer journeys |
| Load (planned) | k6 | API throughput, concurrency, latency |
| Resilience | Fault injection & tests | Duplicate messages, relay failures, concurrent refresh races, partial notification retries |

> **Current verified baseline:** 14 Vitest test files, **47/47 tests passing** (including live PostgreSQL, RabbitMQ, and MinIO smoke test). Implemented security controls include Argon2id (+ dummy verify), HS256 JWT with strict `typ` check, refresh family revocation on reuse, CSRF `Origin`/`Sec-Fetch-Site` guards, `helmet`/CORS allowlist, Token Bucket rate limiting, HMAC-SHA256 webhook verification (`timingSafeEqual` + 5-min replay window), secret/presigned-URL log redaction, and `execFile` argument-array `ffprobe`/FFmpeg invocations.

### 6. Critical invariants

- No job exists without its durable video/upload state.
- A committed processing transition has corresponding outbox intent.
- Duplicate messages do not create duplicate logical outcomes.
- A live lease prevents another worker from claiming the same job; an expired lease can be recovered.
- A succeeded job is not rerun destructively.
- A video is never published with a missing required rendition.
- Private playback is denied without valid authorization.
- Event replay does not double-count views, watch seconds, or unique viewers.
- Redis loss does not lose authoritative application state.

### 7. Proof scenarios

| # | Scenario | Pass condition |
|---|---|---|
| 1 | Kill worker during FFmpeg | Job is recovered and reaches success or explicit failure |
| 2 | Deliver same job message twice | One logical job outcome and no corrupt publication |
| 3 | Stop RabbitMQ after upload completion | Outbox publishes after broker returns |
| 4 | Crash relay after publish before DB sent marker | Duplicate is safely handled |
| 5 | Queue a burst of 20 videos | Queue drains within measured capacity; API remains responsive |
| 6 | Replay watch events | Aggregates (including `unique_viewers`) do not double count |
| 7 | Expired/altered/wrong-video token | Edge/API rejects request |
| 8 | Disconnect Redis | Core state remains correct; cache fallback works |
| 9 | Kill analytics consumer after DB commit before offset commit | Replay is deduplicated |
| 10 | Restore database backup | Login, metadata, and job state are usable |
| 11 | Interrupt multipart upload | Client resumes from confirmed parts |
| 12 | Delete published video | New playback denied immediately; cleanup completes safely |

### 8. Load testing & exit criteria

Load test owned infrastructure only: read-heavy metadata, auth/rate-limits, upload-session creation (avoid uncontrolled provider egress), concurrent playback against test assets, watch-event bursts, and queue drain rate.

A release is **not** production-ready from unit tests alone. Required evidence: integration tests, upload-to-playback E2E, authz tests, proof scenarios above, and a verified restore drill.

---

## Part 3: Engineering Evidence Standards

Store measured evidence under `docs/engineering/` (created as artifacts are produced): `benchmark-results/`, `failure-injection/`, `security-review/`, `postmortems/`, `scaling-experiments/`, `release-checklists/`.

Rules:
1. Record commit SHA, date, hardware/limits, topology, dataset, duration, p50/p95/p99, throughput, errors, CPU/RAM/disk/network, queue/consumer lag, bottlenecks, and limitations for every benchmark.
2. Distinguish **target**, **estimate**, and **measured result**.
3. Never claim a reliability property based only on code inspection; demonstrate it with tests.
4. Include failures and limitations, not just successful numbers.
5. Keep credentials, personal data, and signed URLs out of evidence.
