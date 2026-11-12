# Sprint 2: real providers

Goal: replace the Sprint 1 placeholders with real services, one adapter at a time, without changing any route.

| Adapter | Status |
|---|---|
| Store → Postgres | **Done** (8 Nov 2026) |
| Auth → Firebase | Next |
| Mail → Resend | Planned |
| Captcha → Turnstile | Planned |
| Blob → GCS signed URLs | Blocked on GCP billing |
| Payments → Dodo/Paddle | Planned |

## Postgres store

- `apps/api/src/adapters/postgres-store.ts` implements the same `Store` interface as the memory store. Select it with `DB_DRIVER=postgres` and `DATABASE_URL`.
- New migration `db/migrations/20261108000000_store_parity.sql`:
  - `devices.revoked`
  - `processed_events` for payments webhook idempotency
  - a `seq` identity column on each table, so "newest first" breaks ties the same way the memory store does
- Demo seed data now defaults to off for Postgres. `SEED=1` turns it on explicitly; never set it against the Oracle database.
- Tests: `pnpm --filter @glint/api test:pg` runs the whole API suite against Postgres, each test in its own throwaway schema. The default database is local Docker (`pnpm db:up`, port 5433); override it with `TEST_DATABASE_URL`. CI runs it in the `api-postgres` job.

### Results
- API suite: 37/37 on memory and 37/37 on Postgres.
- The end-to-end script passed 41/41 with the API on Postgres, and the data survived an API restart.
- Fixes found by running on Postgres:
  - Ids that aren't UUIDs now return "not found" instead of a 500 error.
  - Customer export used the date `0000-00-00`, which Postgres rejects; it now uses `1970-01-01`.

## Running locally against the Oracle VM

```sh
ssh -i ~/.ssh/glint-db.key -N -L 5434:localhost:5432 opc@<oracle-ip>   # keep this open
DATABASE_URL="postgres://glint:<password>@localhost:5434/glint?sslmode=disable" pnpm db:migrate
```

Then set these in `apps/api/.env` and run `pnpm dev:api`:
- `DB_DRIVER=postgres`
- `DATABASE_URL=postgres://glint:<password>@localhost:5434/glint?sslmode=disable`
- `SEED=` (empty)
