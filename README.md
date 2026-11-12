# Glint

AI companion for the Mac that lives at your cursor. Monorepo for the desktop app, the web frontend (landing + admin) and the API.

```
apps/
  desktop/   Tauri v2 (Rust in src-tauri/, React in src/) → signed DMG on Google Cloud Storage
  web/       Next.js: landing page + /admin → Cloud Run (asia-south1)
  api/       Hono on Node → Docker on the GCP VM
packages/
  shared/    zod schemas + types shared by all apps (waitlist, plans, licence token)
db/
  migrations/  Postgres migrations (dbmate). Only the API runs them.
infra/
  docker-compose.yml  local Postgres (+ API with --profile full)
  cloudrun/           web deploy notes
  scripts/            backups (pg_dump → R2), release helpers
```

## Prerequisites

- Node 24 + pnpm (`corepack enable`)
- Docker (local Postgres)
- Rust (`curl https://sh.rustup.rs -sSf | sh`) and Xcode Command Line Tools, for the desktop app

## Getting started

```sh
pnpm install
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local

pnpm db:up          # Postgres in Docker
pnpm db:migrate     # apply db/migrations

pnpm dev:api        # http://localhost:8787/health
pnpm dev:web        # http://localhost:3000 (admin at /admin)
pnpm dev:desktop    # Tauri window (needs Rust)
```

`pnpm build`, `pnpm typecheck` and `pnpm lint` run across the whole repo through Turborepo.

## Rules

- Apps never import from each other. Shared code goes in `packages/shared`.
- No secrets in the repo: only `.env.example` files. Real values live in GitHub Actions secrets and the VM's `.env`.
- Database changes only through `db/migrations` (`pnpm --filter @glint/api db:new <name>`).

Design docs live in Notion (Glint.ai → High-level design).
