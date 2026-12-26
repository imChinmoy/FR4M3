# Operations: DevOps, Observability, Capacity & Runbooks

---

## Part 1: DevOps and Infrastructure

### 1. Environments

| Environment | Infrastructure | Purpose |
|---|---|---|
| Local | Docker Compose (PostgreSQL 16, Redis 7, RabbitMQ 3.13, Chainguard non-root MinIO `cgr.dev/chainguard/minio:latest`) | Fast development and integration tests (note: official `minio/minio` was removed from Docker Hub / restricted on Quay) |
| CI | Ephemeral containers / Testcontainers | Repeatable validation |
| Staging | Small VPS / k3s or Compose | Deployment and smoke tests |
| Production / pilot | k3s on VPS + managed edge/object storage | Real pilot (single-node = not HA) |

### 2. Containers & CI/CD

- **Containers:** Multi-stage builds, non-root runtime user, pinned base images, minimal deps, health checks, K8s resource requests/limits, immutable commit-SHA tags, Trivy scan, no baked secrets.
- **PR CI:** Frozen lockfile install → lint → type-check → unit tests → Testcontainers integration tests → contract/schema compatibility tests → dependency audit & secret scan → build affected images.
- **Main deploy:** Build & scan images → push to GHCR → update deployment digest/ref → Argo CD sync → smoke tests → record deployment metadata.

### 3. Migrations, Kubernetes, Terraform & GitOps

- **Migrations:** Version-controlled, run as a dedicated Job (never concurrently in API replicas), expand/contract pattern, backup before high-risk changes.
- **Kubernetes:** Deployments (API/workers), internal Services, ConfigMaps, managed Secrets, Jobs (migrations), CronJobs (cleanup/reconciliation), TLS Ingress. Graceful worker `SIGTERM` handling.
- **KEDA autoscaling (post-MVP):** Scale workers on queue depth/external metric with explicit min/max replicas, queue threshold, cooldown, per-pod concurrency, and safe scale-down that does not interrupt active FFmpeg jobs.
- **Terraform:** Remote encrypted state, pinned providers, review plans before apply; manage VPS/network, DNS, storage bucket policies, CDN/edge worker, firewall rules.
- **GitOps (Argo CD):** Git as desired state, promote tested image digests, encrypted secrets (never plain Git), rollback by reverting digest.

### 4. Backups & cost controls

- Minimum daily PostgreSQL backup (add WAL/PITR if RPO demands); encrypted & access-restricted; monthly restore drill recording actual RPO/RTO. Review object storage lifecycle/versioning. *An untested backup is unverified.*
- Cost controls: upload quotas/duration limits, monitor storage/requests/egress, worker concurrency caps, size observability stack to VPS, provider budget alerts.

---

## Part 2: Observability & SLOs

### 5. Three pillars

- **Logs (JSON):** `timestamp`, `level`, `service`, `environment`, `traceId`, `requestId`, `jobId`, `videoId`, `message`, `errorCode`. Never log passwords, raw tokens, presigned URLs, or sensitive metadata.
- **Metrics (Prometheus; avoid high-cardinality labels like user/video/trace IDs):**
  - *API:* `http_requests_total`, `http_request_duration_seconds`, `http_errors_total`, `http_in_flight_requests`.
  - *Jobs:* `jobs_created_total`, `jobs_completed_total`, `jobs_failed_total`, `job_duration_seconds`, `job_queue_wait_seconds`, `job_lease_expirations_total`, `worker_active_jobs`.
  - *Messaging:* RabbitMQ queue depth & oldest message age, publish confirms/failures; Redpanda consumer lag, duration, errors, rebalances.
  - *Redis:* cache hits/misses, latency, memory, evictions, connection errors.
  - *Media/storage:* upload completion/failure, transcode duration by rendition, output bytes, storage errors, CDN cache hit ratio & origin requests.
- **Traces (OpenTelemetry, W3C `traceparent`):** Propagated across HTTP, PostgreSQL, outbox relay, RabbitMQ, FFmpeg stages, object storage, and Redpanda.

### 6. Dashboards, alerts & SLOs

- **Dashboards:** Service overview · Processing pipeline · Streaming/CDN · Analytics · Infrastructure · Database & Redis.
- **Initial alerts (tune to baseline):**

| Alert | Initial condition |
|---|---|
| API error rate | 5xx > 2% for 5 minutes |
| API latency | p95 exceeds threshold for 10 minutes |
| Stuck queue | Oldest queued job > 15 minutes |
| Dead-letter message | Any new DLQ message |
| Worker crash loop | Repeated restarts |
| Redpanda consumer lag | Above workload threshold for sustained period |
| Disk / DB connections | > 80% |
| Backup failure | Any missed scheduled backup |

- **Initial pilot SLO candidates:** 99% monthly availability (core API & playback authz); 100% of accepted jobs reach success or explicit terminal failure; API p95 < 300 ms for non-upload endpoints under documented load.

---

## Part 3: Capacity Planning

Track uploads/day, source size/duration/resolution, transcode time per source minute, concurrent viewers, avg bitrate, segment request rate, watch event rate, retention, CDN hit ratio, and worker concurrency.

- **Storage estimate:** `output_bytes ≈ total_bitrate_bps × duration_s / 8`. Example: three renditions at 0.9 + 2.9 + 5.1 = 8.9 Mbps for 1 hour ≈ **4.0 GB** (before originals, captions, multipart temp data, deletions/versioning, backups).
- **Bandwidth estimate:** 1 viewer at 2.5 Mbps → 100 concurrent viewers ≈ 250 Mbps before protocol overhead; CDN hit ratio governs origin load.
- **Queue sizing:** Track arrival rate `λ`, worker service rate `μ`, worker count `c`; aggregate capacity must exceed sustained `λ`. Benchmark FFmpeg directly (do not assume 1 worker = 1 CPU core).
- **DB/Redis:** Bound connection pools per replica so `replicas × pool_size < max_connections`. Set deliberate Redis eviction policy.

Benchmark record template fields: Commit SHA · Date · Host CPU/RAM · Container limits · Source sample · Concurrent uploads/viewers · API RPS & p95/p99 · Transcode wall time · Queue wait · CDN cache hit ratio · Errors · Bottleneck · Follow-up.

---

## Part 4: Operational Runbooks

*Replace placeholders with real dashboard names and commands once infrastructure exists. Before any destructive action, confirm environment, affected resource, authorization, and rollback path.*

### Runbook 1: Dead-letter job

**Trigger:** Message enters `jobs.dead-letter` or a job reaches terminal `failed`.
1. Capture environment, `jobId`, `videoId`, `messageId`, `traceId`.
2. Inspect job row, attempt history, sanitized error, and worker logs.
3. Classify as invalid input, transient dependency issue, resource limit, or code defect.
4. Do not blindly requeue malformed media or deterministic code failures.
5. Fix the underlying cause (or confirm transient), then trigger `POST /admin/jobs/:jobId/retry` (audited).
6. Verify the new attempt acquires a lease, progresses, and commits valid outputs/video state.
7. Record cause, remediation, and retry-policy adjustments. *Never manually edit production job rows without an approved recovery procedure and backup.*

### Runbook 2: Queue backlog

**Trigger:** Oldest queued job exceeds threshold or queue depth grows continuously.
- **Diagnose:** Compare arrival vs completion rate; check active workers & resource saturation; inspect RabbitMQ health, unacked count, consumer count, retry queues, DLQ, storage latency, FFmpeg duration, and whether one poison job loops.
- **Mitigate:** Restore failed workers/dependencies; scale worker replicas within cluster capacity; reduce per-worker concurrency if contention slows FFmpeg; pause nonessential workloads. *Do not purge queues to make dashboards look green.*
- **Verify:** Queue depth and oldest-message age trend down; API latency stays within operating envelope.

### Runbook 3: Worker outage

**Trigger:** Zero ready worker replicas, repeated crashes, or no job completions.
1. Check deployment status, pod events, restarts, and recent image deploys.
2. Inspect logs by job/trace ID.
3. Check RabbitMQ connectivity/credentials, DB availability/pool exhaustion, disk/RAM/CPU limits, and FFmpeg processes.
4. Roll back bad image if correlated with a deployment.
5. Confirm unacked messages redeliver or leases expire (no job stranded `running`).
6. Monitor queue drain and error rate. *Do not delete queues, manually ack messages, or mark jobs succeeded without verified outputs.*

### Runbook 4: Database restore

**Preconditions:** Confirm incident scope, target environment, latest valid backup timestamp, stakeholder notice, and ensure restore target is isolated from active writers.
1. Provision clean PostgreSQL target and restore selected backup (plus WAL/PITR if configured).
2. Validate schema version, row counts, and critical tables (`users`, `videos`, `jobs`, `video_renditions`, `outbox`, `refresh_tokens`, `audit_logs`).
3. Point staging/test app at restored DB and run smoke tests (auth, metadata reads, manifest resolution, pending job recovery).
4. Switch production only after approval.
5. Reconcile object storage vs database state (objects/metadata drift).
6. Record actual RPO and RTO; verify no secret or backup exposure.

### Runbook 5: Private video deletion

**Required:** Block new playback authorization immediately, then remove stored objects and purge CDN cache.
1. Verify requester is owner or `admin`.
2. Mark video `deleting`, revoke/invalidate playback authorization, and record in `audit_logs`.
3. Confirm edge authorization rejects new requests.
4. Enumerate versioned outputs, originals, captions, and thumbnails; delete in bounded batches with transient retries.
5. Request CDN purge if required by cache policy.
6. Verify object absence and authorization denial.
7. Mark video `deleted` and retain minimal audit metadata. *(Note: previously downloaded content cannot be remotely recalled; token expiry and purge delay must be documented.)*
