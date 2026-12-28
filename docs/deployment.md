# Deployment

FreeFrame Enhanced is deployed with one compose file, [`docker-compose.yml`](../docker-compose.yml).
Dokploy's test2 service builds it from this repository and **redeploys on every push**.

It runs three containers:

| Service | What it does |
|---|---|
| `api` | FastAPI behind gunicorn (2 workers, set in the compose `command`). Runs `alembic upgrade head` on every start, then serves on port 8000. |
| `web` | Next.js frontend built from `apps/web/Dockerfile.prod`. |
| `redis-freeframe-test2` | Redis for rate limits and live events. |

PostgreSQL and S3-compatible storage are external. Every setting comes from the Dokploy
service environment; [`.env.example`](../.env.example) lists them with comments.

## Media is prepared by the desktop app

The server does not transcode. The desktop app (`apps/desktop`) converts each video to HLS
on the user's computer and uploads it through the `/hls-ingest/*` API. There is no media
worker and no FFmpeg on the server. See [media-preparation.md](media-preparation.md) and
[integracion-ingest.md](integracion-ingest.md).

## Background workers

`docker-compose.yml` runs **no Celery workers**. Without them:

- Invitation and notification emails are queued but not sent.
- Soft-deleted items are not hard-deleted after `SOFT_DELETE_RETENTION_DAYS`.
- The stale-upload reaper, orphan sweep and storage measuring do not run.

test2 shares its bucket with production, so this is the safe default. Before adding
`email_worker`, `maintenance_worker` or `beat` (see `docker-compose.local.yml` for their
commands), give test2 its own bucket: the cleanup tasks delete storage objects that the
test2 database no longer references.

Queues, if you do add workers:

| Queue | Consumer | Tasks |
|---|---|---|
| `email_high` | `email_worker` | magic codes, invites |
| `email_low` | `email_worker` | mentions, comments, approvals, share notices |
| `maintenance` | `maintenance_worker` | retention GC, stale-upload reaper, orphan sweep, storage measuring |

Routing lives in `apps/api/tasks/celery_app.py`. `apps/api/tests/test_celery_queue_topology.py`
fails if a task is routed to a queue that no worker in `docker-compose.local.yml` consumes.

## External PostgreSQL

Any PostgreSQL 15+ works:

```bash
DATABASE_URL=postgresql://user:password@host:5432/freeframe
```

The API applies migrations when it starts. To run them by hand inside the container:

```bash
cd /workspace/apps/api && alembic upgrade head
alembic current   # shows the applied revision
```

## External S3 Storage

Works with AWS S3, Cloudflare R2, Backblaze B2, DigitalOcean Spaces, Silo, Garage and MinIO.

```bash
S3_STORAGE=minio          # anything other than "s3" for a non-AWS provider
S3_BUCKET=freeframe       # 3-63 chars: lowercase letters, digits, hyphens, dots
S3_ACCESS_KEY=...
S3_SECRET_KEY=...
S3_REGION=auto
S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
S3_PUBLIC_ENDPOINT=       # empty means the same as S3_ENDPOINT
```

With `S3_STORAGE=s3` the endpoint must be AWS; the API refuses to start with a non-AWS
endpoint. Non-AWS providers use path-style addressing and SigV4.

| Provider | `S3_ENDPOINT` |
|---|---|
| Cloudflare R2 | `https://<account-id>.r2.cloudflarestorage.com` |
| Backblaze B2 | `https://s3.<region>.backblazeb2.com` |
| DigitalOcean Spaces | `https://<region>.digitaloceanspaces.com` |
| Silo / MinIO | `http://your-silo-host:9000` |
| Garage | `http://your-garage-host:3900` |

### Bucket CORS

Browsers read media straight from the bucket with presigned URLs, so the bucket needs a
CORS rule for each FreeFrame origin:

```json
{
  "CORSRules": [{
    "AllowedOrigins": ["https://your-freeframe-domain.example"],
    "AllowedMethods": ["GET", "PUT", "POST", "HEAD"],
    "AllowedHeaders": ["content-type", "content-md5", "x-amz-content-sha256", "x-amz-date", "x-amz-decoded-content-length"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }]
}
```

- `DELETE` is left out on purpose; browsers never delete objects.
- Keep header names lowercase. Garage compares them exactly; R2, AWS, Silo and Ceph ignore case.
- Use one rule per origin. Garage joins several origins into one invalid header.
- On a non-AWS provider the API writes these rules at startup when its key is allowed to
  (origins: `FRONTEND_URL`, `http://localhost:3000` and `CORS_ALLOW_ORIGINS`).
  **test2 sets `S3_MANAGE_BUCKET_CORS=false`** because the bucket is shared; set the rules
  on the provider instead.
- Hetzner Object Storage only accepts CORS through its API: `aws s3api put-bucket-cors`.

## Email

```bash
MAIL_PROVIDER=smtp            # or ses
MAIL_FROM_ADDRESS=noreply@example.com
MAIL_FROM_NAME=               # empty follows the branding name
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=...
SMTP_PASSWORD=...
SMTP_USE_TLS=true

# SES instead of SMTP
AWS_MAIL_ACCESS_KEY_ID=...
AWS_MAIL_SECRET_ACCESS_KEY=...
AWS_MAIL_REGION=us-east-1
```

Emails are sent by `email_worker`, which test2 does not run (see above).

## Configuration reference

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | — | PostgreSQL connection string |
| `REDIS_URL` | — | `redis://redis-freeframe-test2:6379/0` on test2 |
| `S3_STORAGE` | `minio` | `s3` only for AWS |
| `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION` | — | |
| `S3_ENDPOINT` | — | Required for non-AWS providers |
| `S3_PUBLIC_ENDPOINT` | `S3_ENDPOINT` | Host browsers use for presigned URLs |
| `S3_STORAGE_CLASS` | — | Class for objects the API writes. MinIO/Silo accept only `STANDARD` and `REDUCED_REDUNDANCY`; Garage ignores it; `GLACIER`/`DEEP_ARCHIVE` are rejected |
| `S3_MANAGE_BUCKET_CORS` | `true` | `false` when someone else owns the bucket CORS |
| `JWT_SECRET` | — | `openssl rand -hex 64` |
| `FRONTEND_URL` | — | Exact public URL of the web app, used for links and CORS |
| `NEXT_PUBLIC_API_URL` | — | Build argument of the web image |
| `CORS_ALLOW_ORIGINS` | — | Extra allowed origins, comma separated |
| `SOFT_DELETE_RETENTION_DAYS` | `30` | `0` keeps soft-deleted items forever |
| `MAX_UPLOAD_BYTES` | `0` | Keep `0`: desktop uploads refuse to start while a per-file or storage limit is set |
| `HLS_PROXY_SEGMENTS` | `false` | Serve HLS segments through the API |
| `HLS_INGEST_ALLOW_UNSAFE_PUT` | `false` | Allows presigned PUTs for desktop uploads (`true` on test2) |
| `DESKTOP_LATEST_VERSION`, `DESKTOP_DOWNLOAD_URL`, `DESKTOP_RELEASE_NOTES` | — | Update notice shown by the desktop app |
| `DISABLE_DOCS` | — | Hides `/docs` and `/openapi.json` |

Original-file downloads are an instance setting: Admin Dashboard → Instance settings → Downloads.

### Serving under a sub-path

Set `NEXT_PUBLIC_BASE_PATH=/freeframe` and `FRONTEND_URL=https://example.com/freeframe`.
The base path is baked into the web image at build time, so rebuild it after changing it.
The API stays at `/api` on the root of the domain.

### Behind a reverse proxy

Dokploy's Traefik handles HTTPS. Any other proxy must forward `X-Real-IP`,
`X-Forwarded-For` and `X-Forwarded-Proto`. Behind Cloudflare use SSL mode **Full**.

## Monitoring

- Health: `GET /health` on the API container returns `{"status":"ok"}`; the compose healthcheck probes it.
- Logs: the API writes gunicorn access logs to stdout; read them in Dokploy.

## Backups

| What | How | Priority |
|---|---|---|
| PostgreSQL | `pg_dump "$DATABASE_URL" \| gzip > freeframe-$(date +%F).sql.gz` | Critical |
| Bucket | Provider versioning or `mc mirror` / `rclone sync` to a second bucket | Important |
| Environment | Export the Dokploy service environment | Important |

Restore a dump with `gunzip -c dump.sql.gz | psql "$DATABASE_URL"`.

## Troubleshooting

**The API keeps restarting.** A migration probably failed; the container log shows the
alembic error. Run `alembic current` to see where it stopped.

**Media does not load in the browser.** Check the bucket CORS rule lists the exact
`FRONTEND_URL` origin, and that `S3_PUBLIC_ENDPOINT` is reachable from the browser over HTTPS.

**Desktop uploads fail.** The desktop app uploads through `/hls-ingest/*`. A 503 means
`HLS_INGEST_ALLOW_UNSAFE_PUT` is off, or `MAX_UPLOAD_BYTES` or an instance storage limit
is set. Otherwise check the job list in the desktop app and the API log.

**Emails are not arriving.** test2 runs no `email_worker`. The API also logs a warning at
startup when SMTP or SES is not configured.
