# Sprint 1: Beta skeleton end-to-end (placeholders for every cloud service)

**Sprint goal:** a visitor can join the waitlist on the landing page, an admin can invite them from /admin,
the invited user can sign in from the desktop app, pick a plan (BYOK or On-device trial), and run a simple task
that shows up in the notch. Every cloud service is a placeholder behind an interface, so real providers drop in later.

## Process (agile, model first)

1. **Model** — done first: `packages/shared` holds every entity, API contract and the desktop task model.
   Only the orchestrator edits `packages/shared`. If an agent needs a contract change, it records it under
   "Contract change requests" in its own plan file and works around it locally.
2. **Plan** — each agent writes `docs/sprint-1/<area>.md`: user stories, acceptance criteria, task list.
3. **Build** — implement in small, working increments inside the agent's own app folder.
4. **Test** — typecheck, lint, automated tests, and running the app. Fix and re-test until green.
5. **Review** — the plan file is updated with what's done, what's deferred, and known issues.

## Ownership (no agent edits another agent's folder)

| Area | Folder | Dev port |
| --- | --- | --- |
| API | `apps/api` (+ `db/migrations`) | 8787 |
| Web (landing + admin) | `apps/web` | 3000 |
| Desktop | `apps/desktop` | 1420 (Vite) |
| Contracts | `packages/shared` | orchestrator only |

## Placeholders (all selectable by env var, placeholder is the default)

| Service | Placeholder | Real one later |
| --- | --- | --- |
| Database | In-memory store (`DB_DRIVER=memory`), seeded with demo data | Postgres on Oracle VM (`DB_DRIVER=postgres`) |
| Auth | Dev bearer tokens `dev:<uid>:<email>[:admin]` (see `devToken()` in shared) | Firebase Auth |
| Email | Console mailer + in-memory outbox at `GET /api/dev/outbox` | Resend / Brevo |
| Captcha | Always passes when token is `dev-ok` | Cloudflare Turnstile |
| DMG storage | Fake signed URL to `/api/dev/blob/...` with expiry | GCS V4 signed URLs |
| Payments | Fake checkout page + `POST /api/payments/webhook` with `x-dev-signature: dev` | Dodo / Paddle |
| Licence signing | Real Ed25519 (node:crypto) with a dev key generated at startup | Same, key from secret |
| Local LLM | Mock provider with canned, deterministic responses | llama.cpp sidecar |
| BYOK LLM | Mock provider (no network) | Anthropic / OpenAI / Kimi |
| Fn + click trigger | Global shortcut (Option+Space) | CGEventTap Swift plugin |

## Definition of done (per area)

- `pnpm --filter <pkg> typecheck`, `lint` (where present) and `build` pass.
- Automated tests for the core logic pass.
- The app actually runs, and the plan file's acceptance criteria are checked off.

## Sprint review (7 Nov 2026)

| Check | Result |
| --- | --- |
| API: typecheck, build, vitest | 37/37 tests pass |
| Web: typecheck, lint, build, vitest | 52/52 tests pass |
| Desktop: typecheck, vitest, Vite build | 50/50 tests pass |
| Desktop: cargo test, clippy (-D warnings), `tauri build --debug` | 26/26 tests pass, clean, `.app` bundles and launches |
| End-to-end script (waitlist → confirm → invite → download → desktop sign-in → device → On-device trial → licence verify → checkout/webhook → paid licence → admin suspend → audit → stats) | 41/41 checks pass |
| Browser: landing waitlist submit, admin login, dashboard, customers | Works against the real API |

**Bug found in integration and fixed:** web, desktop and the API seed each made up a different placeholder user id for the same email
(`dev-…`, `u_…`, `admin-1`), so the seeded admin got "Email belongs to another account" after signing in to /admin.
Fixed with one shared helper, `devUidFromEmail()` in `packages/shared`, used by all three.

**Contract changes applied this sprint:** `ApiErrorCode`, `UpdateQuery`, `DevOutboxResponse`, `DashboardStats.daily`,
`LeadListQuery.since`, optional `reason` on `resend_email`, `MacRam` type, licence token format docs + `LICENCE_PUBLIC_KEY_PROD`,
heartbeat delta semantics, `FILE_CHANGING_TOOLS`, `TOO_COMPLEX_HEADLINE`, `devUidFromEmail`.

**Not yet verified:** the desktop windows (radial, pill, notch, onboarding) by hand. Steps are in `desktop.md`.

**Carry-over to Sprint 2:** Postgres store (+ migrations for `devices.revoked`, `payment_events`), Firebase Auth, Resend, Turnstile,
GCS signed URLs, real payments provider, Fn+click CGEventTap, selected-text capture, pointer overlay, llama.cpp sidecar, Keychain,
deploy workflows. Desktop should import `TOO_COMPLEX_HEADLINE` / `FILE_CHANGING_TOOLS` from shared instead of its local copies.
Customers list shows suspended accounts' licence as active/trialing; consider showing "suspended" there.
