#!/usr/bin/env bash
# Nightly Postgres backup to Cloudflare R2 (run by cron on the DB VM).
# Needs: DATABASE_URL, R2_BUCKET, R2_ENDPOINT and AWS-style R2 credentials in the environment.
set -euo pipefail
stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
file="/tmp/glint-${stamp}.dump"
pg_dump --format=custom --no-owner "$DATABASE_URL" > "$file"
aws s3 cp "$file" "s3://${R2_BUCKET}/db/${stamp}.dump" --endpoint-url "$R2_ENDPOINT"
rm -f "$file"
# Retention (14 days) is set as an R2 lifecycle rule on the bucket.
