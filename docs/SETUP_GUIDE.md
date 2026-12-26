# FR4M3 Setup Guide

Step-by-step guide to run FR4M3 locally from a clean checkout, choose your storage provider (**MinIO / S3 / R2** or **Cloudinary free tier**), configure optional **SMTP / webhook notifications**, run tests, and troubleshoot common issues.

---

## 1. Prerequisites

| Tool | Required? | Recommended version | Purpose |
|---|---|---|---|
| Node.js | Yes | `22+` (LTS) | Runtime for API, transcoder, and tooling |
| `pnpm` | Yes | `10+` | Workspace package manager |
| Docker + Docker Compose | Yes | Docker `24+`, Compose `v2+` | Runs PostgreSQL, Redis, RabbitMQ, MinIO |
| `ffmpeg` + `ffprobe` | Optional (needed for real transcoding) | `6+` | Media probing & HLS generation |
| `curl` / `jq` | Optional | any | Manual API smoke tests |

Verify your toolchain:

```bash
node --version
pnpm --version
docker --version && docker compose version
ffmpeg -version | head -n 1
ffprobe -version | head -n 1
```

---

## 2. Install Dependencies

```bash
git clone <your-repo-url> FR4M3
cd FR4M3
pnpm install
```

> **Note (`pnpm` build scripts):** FR4M3 uses two native/build-script dependencies: **`esbuild`** (for `tsx` / `vitest`) and **`argon2`** (for Argon2id password hashing). If pnpm prompts about ignored build scripts, approve them:
> ```bash
> pnpm approve-builds esbuild argon2 -y
> ```

---

## 3. Configure Environment (`.env`)

Create your local `.env` from the template (never commit `.env`):

```bash
cp .env.example .env
```

Generate strong local secrets for `JWT_ACCESS_SECRET` and `PLAYBACK_TOKEN_SECRET` (must be **at least 16 characters** or startup validation rejects them):

```bash
node -e "console.log('JWT_ACCESS_SECRET=' + require('crypto').randomBytes(24).toString('hex'))"
node -e "console.log('PLAYBACK_TOKEN_SECRET=' + require('crypto').randomBytes(24).toString('hex'))"
```

Paste those values into `.env`.

### Choose a Storage Provider (`STORAGE_PROVIDER`)

#### Option A — Local MinIO / Cloudflare R2 / AWS S3 (default)

```env
STORAGE_PROVIDER=s3
S3_ENDPOINT=http://localhost:9000
S3_REGION=auto
S3_FORCE_PATH_STYLE=true
S3_BUCKET=fr4m3
S3_ACCESS_KEY_ID=minioadmin
S3_SECRET_ACCESS_KEY=minioadmin
```

- For **Cloudflare R2** or **AWS S3**, set `S3_FORCE_PATH_STYLE=false` and replace endpoint, bucket, and credentials with your provider values.

#### Option B — Cloudinary (free-tier friendly)

When `STORAGE_PROVIDER=cloudinary`, S3 variables are **not** required:

```env
STORAGE_PROVIDER=cloudinary
CLOUDINARY_CLOUD_NAME=your-cloud-name
CLOUDINARY_API_KEY=your-api-key
CLOUDINARY_API_SECRET=your-api-secret
CLOUDINARY_FOLDER=fr4m3
```

### Optional Notifications (SMTP Email + Signed Webhook)

Both channels are optional—unset channels are cleanly skipped with a structured log.

```env
# Outbox polling frequency (ms)
OUTBOX_POLL_INTERVAL_MS=1000

# SMTP email (works with Mailtrap, Mailpit, Gmail App Password, Resend SMTP, etc.)
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your-smtp-user
SMTP_PASS=your-smtp-password
SMTP_FROM=FR4M3 <noreply@fr4m3.local>

# Signed HMAC-SHA256 webhook (used for BOTH outbound notifications and inbound /webhooks/processing verification)
NOTIFICATION_WEBHOOK_URL=https://example.com/webhooks/fr4m3
NOTIFICATION_WEBHOOK_SECRET=replace-with-at-least-16-char-secret
```

---

## 4. Start Local Infrastructure (Docker Compose)

```bash
pnpm compose:up
```

Verify containers are running and healthy:

```bash
docker compose -f infra/docker/docker-compose.yml ps -a
```

### Local Services & Ports

| Service | Host Port(s) | Credentials | Notes |
|---|---|---|---|
| PostgreSQL 16 | `5432` | `fr4m3` / `fr4m3` (DB: `fr4m3`) | Source of truth (14 tables) |
| Redis 7 | `6379` | none | Disposable cache/rate-limit/SSE (used in M3) |
| RabbitMQ 3.13 | `5672` (AMQP), `15672` (UI) | `guest` / `guest` | Job & notification queues |
| MinIO (Chainguard) | `9000` (S3 API), `9001` (Console) | `minioadmin` / `minioadmin` | Private bucket `fr4m3` auto-created by `minio-init` |

> **Why Chainguard MinIO?** Official `minio/minio` images were removed from Docker Hub and restricted on Quay.io, so `infra/docker/docker-compose.yml` uses hardened, non-root `cgr.dev/chainguard/minio:latest` and `cgr.dev/chainguard/minio-client:latest`.

---

## 5. Run Database Migrations

Load `.env` into your shell and apply migrations:

```bash
set -a && source .env && set +a
pnpm db:migrate
```

Verify all 14 tables exist:

```bash
docker exec fr4m3-postgres psql -U fr4m3 -d fr4m3 -c "\dt"
```

---

## 6. Build, Typecheck & Run Tests

```bash
pnpm build
pnpm typecheck
pnpm test
```

Expected result: all 7 packages build and typecheck cleanly; **14 test files / 47 tests pass** (live PostgreSQL + RabbitMQ must be running for the E2E suites).

---

## 7. Run the Services Locally

Open two terminals (with `.env` loaded in each):

**Terminal 1 — Fastify API + Outbox Relay + Notification Consumer:**
```bash
set -a && source .env && set +a
pnpm dev:api
```

**Terminal 2 — RabbitMQ Transcoder Worker:**
```bash
set -a && source .env && set +a
pnpm dev:transcoder
```

Health checks:

```bash
curl http://localhost:3000/health/live
# {"status":"ok"}

curl http://localhost:3000/health/ready
# {"status":"ok","checks":{"postgres":"ok","rabbitmq":"ok"},"traceId":"..."}
```

---

## 8. Quick End-to-End Smoke Walkthrough

```bash
# 1. Register a viewer account (saves HttpOnly cookies to /tmp/fr4m3.cookies)
curl -c /tmp/fr4m3.cookies -X POST http://localhost:3000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"correct-horse-battery"}'

# 2. Check current user
curl -b /tmp/fr4m3.cookies http://localhost:3000/api/v1/auth/me

# 3. Promote to uploader in dev DB (normally done by an admin via PATCH /api/v1/admin/users/:id)
docker exec fr4m3-postgres psql -U fr4m3 -d fr4m3 \
  -c "UPDATE users SET role='uploader' WHERE email='alice@example.com';"

# 4. Refresh session so the access cookie picks up the new `uploader` role
curl -b /tmp/fr4m3.cookies -c /tmp/fr4m3.cookies -X POST http://localhost:3000/api/v1/auth/refresh

# 5. Create a video record
curl -b /tmp/fr4m3.cookies -X POST http://localhost:3000/api/v1/videos \
  -H "Content-Type: application/json" \
  -d '{"title":"Lecture 1","visibility":"private","consentConfirmed":true}'

# 6. Check processing status (replace <videoId>)
curl -b /tmp/fr4m3.cookies http://localhost:3000/api/v1/videos/<videoId>/processing
```

---

## 9. Stopping & Resetting Local Infra

```bash
pnpm compose:down                                              # stop containers (keeps data volumes)
docker compose -f infra/docker/docker-compose.yml down -v      # stop AND wipe all local DB/queue/MinIO data
```

---

## 10. Troubleshooting

| Issue | Cause | Fix |
|---|---|---|
| `Invalid api configuration: JWT_ACCESS_SECRET` | Secret still set to `replace-me` (< 16 chars) or `.env` not loaded | Generate a 24-byte hex secret and run `set -a && source .env && set +a` |
| `ERR_PNPM_IGNORED_BUILDS` for `esbuild` or `argon2` | pnpm blocked install scripts | Run `pnpm approve-builds esbuild argon2 -y` |
| `pull access denied for minio/minio` | Old image reference | Use the repo's `cgr.dev/chainguard/minio:latest` in `infra/docker/docker-compose.yml` |
| `ECONNREFUSED 127.0.0.1:5432` or `:5672` | Docker containers not running / still booting | Run `pnpm compose:up` and wait until `postgres` & `rabbitmq` show `(healthy)` |
| `403 FORBIDDEN` on `POST /auth/refresh` | `Origin` header not in `CORS_ALLOWED_ORIGINS` | Add your frontend origin to `CORS_ALLOWED_ORIGINS` in `.env` |
| `403` from MinIO on anonymous `GET /fr4m3/` | Expected behavior | Bucket is intentionally private; use presigned URLs only |
| `argon2` error after Node upgrade | Stale native binding | Run `pnpm rebuild argon2` |
