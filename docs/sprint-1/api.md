# Sprint 1 — API plan (`apps/api`)

Contract: `packages/shared/src/*` (`api.ts` lists every endpoint). The API imports every schema from `@glint/shared`.

## User stories and acceptance criteria

1. **Visitor joins the waitlist.** `POST /api/waitlist` validates `WaitlistRequest` and checks the captcha (`dev-ok` passes).
   It rate-limits to 5 per hour per IP and returns `Ok` whether or not the email already exists.
   - A new lead is `pending` and gets a confirmation email in the outbox, with confirm and unsubscribe links.
   - Bad body → 400 `validation_failed`. Bad captcha → 400 `captcha_failed`. Too many → 429 `rate_limited`.
2. **Visitor confirms or unsubscribes.** `GET /api/waitlist/confirm|unsubscribe?token=` → `Ok`, or HTML when a browser asks for `text/html`.
   - A bad token → 400 `invalid_token`.
3. **Admin invites leads.** `POST /api/admin/leads/invite` takes `leadIds` or `count` (the next N confirmed leads, oldest first).
   - Each lead gets an invite code, becomes `invited`, and gets an email with a download link.
   - `GET /api/download?code=` → 302 to a signed blob URL that expires. A bad code → 404 `invalid_code`.
   - The blob route checks the HMAC and the expiry.
4. **Invited user signs in from the desktop app.** The first `POST /api/session` needs a valid invite code; admins don't need one.
   - It creates the profile and marks the lead `joined`.
   - Missing code → 403 `invite_required`. Bad code → 403 `invalid_invite`. Code already used → 409 `invite_already_used`.
5. **User registers the device and picks a plan.**
   - At most 2 non-revoked devices per account → 409 `device_limit`. Re-registering the same device is an update.
   - A revoked device → 403 `device_revoked`. `POST /api/plan` sets the plan.
6. **User starts the trial.** One trial per account and per device hash, across all accounts → 409 `trial_already_used`.
   - The device must be registered first → 404 `device_not_registered`.
7. **App gets a licence.** `POST /api/licence/token` returns a compact JWS signed with EdDSA, carrying `LicenceClaims`, plus the raw base64 public key.
   - Status is decided in this order:
     1. Suspended → 403 `account_suspended`.
     2. Comp grant in the future, or an active subscription → `active`.
     3. Plan `byok` → `none`.
     4. Latest subscription cancelled or refunded, with no trial running → `cancelled`.
     5. Trial in the future → `trialing`.
     6. Trial in the past → `expired`.
     7. Otherwise → `none`.
   - Features: `local` when the status is active or trialing. `byok` when the plan is byok or the status is active or trialing.
8. **User pays.** `POST /api/checkout` → a dev checkout page. Its button posts a `PaymentsWebhookEvent` with `x-dev-signature: dev`.
   - The webhook upserts the subscription and sets the plan to `on_device`. Replaying the same event id does nothing.
9. **Admin runs the beta.**
   - Stats (`DashboardStats`).
   - Leads list with status, macRam, q and pagination, plus resend confirmation.
   - Customers list with every `CustomerFilter`, and customer detail.
   - Every `CustomerActionRequest`. Each one writes an audit row with `{before, after}`; `delete` needs `confirmEmail` to match.
   - Notes, export (also audited) and the audit list.
   - Auth: no token → 401. Not an admin → 403.
10. **Developer runs everything with zero config.** Memory store with seed data, console mailer with `GET /api/dev/outbox`, dev auth, captcha, blob, payments, and a generated Ed25519 key.

## Tasks

- [x] Config from env (all placeholders default), `createApp(deps)` factory, thin `index.ts`
- [x] Errors in the `ApiError` shape (validator hook, onError, notFound)
- [x] Adapters: Store (Memory), Mailer, AuthVerifier, Captcha, BlobSigner, Payments, LicenceSigner
- [x] Seed data
- [x] Routes: public, desktop, payments, admin, dev
- [x] CORS, rate limit
- [x] vitest integration tests that validate every response with the shared schemas
- [x] typecheck / test / build / run the built server and curl it

## Review (end of Sprint 1)

### Done
- Every endpoint in `packages/shared/src/api.ts` is implemented. Every response is built with, or parsed through, the shared zod schema before it is sent.
- Adapters live in `apps/api/src/adapters/`, each an interface plus a placeholder, picked by env and wired in `src/deps.ts`:
  - `Store` → `MemoryStore`
  - `Mailer` → `ConsoleMailer` (outbox)
  - `AuthVerifier` → `DevAuthVerifier`
  - `Captcha` → `DevCaptcha`
  - `BlobSigner` → `DevBlobSigner` (HMAC + expiry)
  - `Payments` → `DevPayments` (checkout page + `x-dev-signature`)
  - `LicenceSigner` → `Ed25519LicenceSigner` (real Ed25519, compact JWS)
- `createApp(deps)` lives in `src/app.ts`, and `src/index.ts` is thin. Every error uses the `ApiError` shape, including validation, malformed JSON, 404s and unexpected errors.
- The seed (`src/seed.ts`, `SEED=1`, on by default in development) creates:
  - 40 leads across all statuses.
  - 13 customers that cover every `CustomerFilter`: trialing, ending soon, expired, paid, comp, byok, inactive, suspended and cancelled.
  - Devices, subscriptions, 30 days of usage, notes, audit rows, and the admin profile `dev-admin-glint-dev` / `admin@glint.dev`.
- **Seeded invite codes** you can use for a desktop sign-in: `GLINT-SEED-0021` … `GLINT-SEED-0025`. These belong to invited leads with no account yet.
- CORS allows `WEB_ORIGIN` and `tauri://localhost`, `http://tauri.localhost` and `http://localhost:1420`, with `Authorization` and `Content-Type`.
- Waitlist rate limit: 5 per hour per IP, off when `NODE_ENV=test`.
- 37 vitest integration tests in `apps/api/test/`, all passing. Typecheck and build pass. The built server was run and curl-tested.

### Behaviour notes (for the web and desktop agents)
- **Licence status precedence:**
  1. Suspended → 403 `account_suspended`, and no token is issued.
  2. A comp grant in the future, or any subscription with status `active` → `active`.
  3. Plan `byok` → `none`.
  4. Latest subscription `cancelled` or `refunded`, with no trial running → `cancelled`.
  5. Trial end in the future → `trialing`.
  6. Trial end in the past → `expired`.
  7. Otherwise → `none`.
- **Features:** `["local","byok"]` when active or trialing. `["byok"]` for byok plans in any other status. Otherwise `[]`.
- **Licence token:** `exp = iat + LICENCE_TOKEN_TTL_DAYS`, in seconds. `publicKey` is standard base64 of the 32 raw key bytes. To verify, prepend the SPKI DER prefix `302a300506032b6570032100`.
  - With no `LICENCE_SIGNING_KEY`, **the key changes on every restart**, so clients must use the `publicKey` from the latest response.
- **Trial start** needs a registered device and sets the plan to `on_device`. It returns 409 `trial_already_used` with `details.reason` set to `"account"` or `"device"`.
- **`device_limit`** (409) puts the active devices in `details.devices`. Re-registering the same hash updates that device. Revoked devices don't count toward the limit, but they get 403 `device_revoked` for register, heartbeat, trial and licence.
- **Heartbeat** counts are treated as *deltas since the last heartbeat* and added to today's UTC `usage_daily` row.
- **Email links** go to the web pages `${WEB_ORIGIN}/confirm?token=`, `/unsubscribe?token=` and `/download?code=`. Those pages call `GET /api/waitlist/confirm|unsubscribe` and `/api/download`.
- **Confirm and unsubscribe** also render a small HTML page when opened directly in a browser (`Accept: text/html`). Fetch clients get `Ok` / `ApiError`.
- **Unsubscribe tokens** are stateless HMACs (`<leadId>.<mac>`). Set `TOKEN_SECRET` to keep them valid across restarts.
- **Session:**
  - Missing code → 403 `invite_required`. Unknown code → 403 `invalid_invite`.
  - Code already used → 409 `invite_already_used`. Email already belongs to another account → 409 `email_in_use`.
  - A deleted account → 403 `account_deleted`.
- **Admin:**
  - The token needs the `:admin` flag and the profile needs `role=admin`. An admin profile is created automatically on first use.
  - A token with the admin flag whose existing profile is a plain user gets 403.
- **Admin actions:**
  - `extend_trial` with no trial → 409 `no_trial`.
  - `resend_email` with template `invite` and no invite code → 409 `no_invite`.
  - `delete` with a mismatched email → 400 `confirm_email_mismatch`.
  - `delete` sets `status=deleted` and scrubs the email on both the profile and the lead. It removes devices, usage and notes but keeps subscriptions as financial records. The audit row keeps no PII.
  - Deleted customers are hidden from the customers list.
  - Export is audited as action `export`. Invites are audited as `invite` with `targetUser: null`.
- **Model manifest and updates** point at signed dev blob URLs (24 h). `sizeBytes` and `sha256` match the small placeholder file, so the desktop app's download check passes.
- **Dev routes** are mounted only when `NODE_ENV !== "production"`: `/api/dev/outbox`, `/api/dev/blob/*` and `/api/dev/checkout/:id`.

### Deferred
- **PostgresStore.** Done in Sprint 2, see `docs/sprint-2/README.md`.
- Real providers: Firebase verifier, Resend/Brevo, Turnstile, GCS signer and Dodo/Paddle. Each is one class that implements the existing interface.
- The customers list and stats are computed in app code over all profiles. That is fine at beta scale; move it into SQL with PostgresStore.

### Known issues
- `NODE_ENV=production` together with `AUTH_DRIVER=dev` is refused at startup, because anyone could act as admin. So the Docker image, which sets `NODE_ENV=production`, won't start until a Firebase verifier exists.
- Memory data, the dev licence key, the blob secret and the token secret all reset on every restart, including `tsx watch` reloads.
- The rate limiter and webhook idempotency are in-process only, which is fine for a single API instance.

### Contract change requests
None open. Iteration 2 resolved all three (`DevOutboxResponse`, `UpdateQuery`, `ApiErrorCode`).

### Iteration 2 (contract update)
- **`DashboardStats.daily`:** 30 UTC days ending today, oldest first.
  - `leads` counts leads by `createdAt` date.
  - The task counts sum `usage_daily` across all users.
  - The last point always equals `leadsToday` and `tasksToday` / `localTasksToday` / `byokTasksToday`.
  - The Store gained `usageSince(date)`.
- **`GET /api/admin/leads?since=today|week`:** `today` means created at or after 00:00 UTC; `week` means the last 7 days.
  - These are the same windows as `leadsToday` and `leadsThisWeek`, so the dashboard card counts match the filtered list totals.
  - `since` combines with `status`, `macRam`, `q` and pagination.
- **`resend_email`:** the optional `reason` is saved in the audit row's `reason`; it is `null` when not given.
- **Imports:** the API now imports `ApiErrorCode`, `UpdateQuery` and `DevOutboxResponse` from `@glint/shared` instead of defining them locally.
  - `AppError` and `errorBody` are typed with `ApiErrorCode`, so the compiler rejects any code that isn't in the shared enum.
  - Tests also check every error code against `ApiErrorCode.options`. No codes outside the enum are used.
- **CORS:** the `/api/*` middleware covers every route, admin included. A preflight from `WEB_ORIGIN` for GET or POST returns 204 with `Access-Control-Allow-Headers: Authorization,Content-Type`.
  - Error responses such as 401 also carry `Access-Control-Allow-Origin`.
  - A test covers this, and I checked it with curl from `http://localhost:3000` against the built server.

### Deviations from the contract
- One additive deviation: `GET /api/waitlist/confirm` and `/unsubscribe` return HTML instead of `Ok` / `ApiError` when `Accept` contains `text/html` and not `application/json`. JSON and fetch clients are unaffected. Otherwise none.

## How to run
```bash
pnpm --filter @glint/api dev          # http://localhost:8787, memory store + seed, zero config
pnpm --filter @glint/api test         # vitest integration tests
pnpm --filter @glint/api typecheck && pnpm --filter @glint/api build
cd apps/api && node --env-file-if-exists=.env dist/index.js
```
- Admin token: `Authorization: Bearer dev:dev-admin-glint-dev:admin@glint.dev:admin`
- User token: `dev:<uid>:<email>`. The first `POST /api/session` needs `{"inviteCode":"GLINT-SEED-0021"}`.
- Emails "sent" by the API: `GET http://localhost:8787/api/dev/outbox`
