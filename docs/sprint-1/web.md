# Sprint 1 — Web (`apps/web`): landing page + admin

Owner: Web agent. Scope: `apps/web` only. Contract: `packages/shared` (read-only for this agent).

## User stories and acceptance criteria

### Visitor (landing page)

1. **Understand Glint quickly.** As a Mac user I want to see what Glint is and how it works so I can decide to join.
   - [x] `/` has hero (headline, subhead, CSS/SVG mock of the radial menu + notch), how it works (3 steps), features (radial menu, Glint pill, notch status, on-device privacy), Beta scope (does / doesn't do yet), pricing (BYOK free vs On-device 7 days free then paid), privacy, FAQ, footer with Privacy/Terms.
   - [x] Responsive from 360px to desktop, light and dark (prefers-color-scheme), keyboard accessible, semantic landmarks, no external images.
   - [x] Title, description and Open Graph metadata set.
2. **Join the waitlist.** As a visitor I want to leave my email and Mac details.
   - [x] Primary CTA scrolls to the form.
   - [x] Fields: email (required), name, use case, Mac chip, RAM (`MacRam`), consent (required), placeholder captcha (`src/components/captcha.tsx`, yields `dev-ok`).
   - [x] `utm_source` / `utm_campaign` captured from the URL.
   - [x] Client-side validation with `WaitlistRequest`; inline field errors; POST `/api/waitlist`; success shows "Check your inbox to confirm"; API errors shown.
3. **Confirm / unsubscribe from email links.**
   - [x] `/confirm?token=` and `/unsubscribe?token=` call the API once and show loading, success, or error (missing token handled).
4. **Download after invite.**
   - [x] `/download?code=` explains install steps and links to `${API}/api/download?code=`.
5. **Read policies.** `/privacy` and `/terms` placeholder pages.

### Admin

6. **Sign in.** `/admin/login` email + password (dev: any password); session token `devToken(uid, email, true)` in localStorage, sent as Bearer; isolated in `src/lib/auth.ts`.
   - [x] Unauthenticated users on any admin page are redirected to login; logout clears the session.
7. **Dashboard.** Stat cards for every `DashboardStats` field (MRR from minor units), each linking to a filtered list where a filter exists.
8. **Leads.** Search, status + RAM filters, pagination, row checkboxes, "Invite selected", "Invite next N", "Resend confirmation", CSV export of the current page. Filters live in the URL.
9. **Customers.** Search, every `CustomerFilter` as tabs, pagination, CustomerSummary columns.
10. **Customer detail.** Profile, licence, devices (revoke), subscriptions, 30-day usage chart, notes (add), audit history, forms for every `CustomerActionRequest` variant with reason, delete requires typing the email, in-page confirm dialogs, Export JSON.
11. **Audit log** (paginated) and **Dev outbox** (emails with clickable links).
12. Loading, empty and error states everywhere.

## Task list

1. Plan doc (this file).
2. `src/lib/api.ts` typed client (zod parsing, `ApiClientError` carrying `ApiError` code/message), `src/lib/auth.ts`, `src/lib/query.ts` (filter/pagination query building), `src/lib/format.ts`.
3. Shared UI: captcha, confirm dialog, data table bits, pagination, states, `useApi` hook.
4. Landing page sections + waitlist form; confirm / unsubscribe / download / privacy / terms pages.
5. Admin: login, console layout (route group `(console)` with auth gate + sidebar), dashboard, leads, customers, customer detail, audit, outbox.
6. Tests (vitest + Testing Library + jsdom) with fixtures parsed by shared schemas.
7. typecheck / lint / test / build / run + curl smoke test.
8. Review: update this file.

---

## Review (end of sprint)

### Done

- **Landing** `/`: hero with a CSS/SVG radial menu + notch mock, How it works, Features, Beta scope, Pricing, Privacy, FAQ (`<details>`), footer. Light and dark via `prefers-color-scheme` tokens in `globals.css`. Skip link, labelled sections, reduced-motion respected. Metadata: title template, description, Open Graph and Twitter card, `metadataBase` glint.saurabhsen.com.
- **Waitlist form** (`src/components/landing/waitlist-form.tsx`): validated with shared `WaitlistRequest` (empty optional strings become `undefined`), inline field errors with `aria-invalid`, UTM read from `window.location.search` at submit time (so the form stays in the prerendered HTML), success / error / submitting states.
- **Captcha placeholder** `src/components/captcha.tsx`: `onToken(token | null)` contract; yields `dev-ok`. Turnstile swaps in behind the same props.
- `/confirm`, `/unsubscribe`: call the API once (a ref guard stops StrictMode double-consuming the token). They show missing-token, loading, success and error states. `/download?code=` gives install steps and links to `${API}/api/download?code=`. `/privacy` and `/terms` are placeholders.
- **API client** `src/lib/api.ts`: `createApiClient({ baseUrl, getToken, fetch })` plus a default `api`. Every response is parsed with the shared zod schemas. Failures throw `ApiClientError { status, code, message, details }`, with `code` coming from `ApiError`, or `network_error` / `http_error` / `invalid_response` / `unauthorized`. Request bodies are validated before sending.
- **Auth placeholder** `src/lib/auth.ts`: `signIn` / `signOut` / `getToken` / `getSession` / `useSession` (`useSyncExternalStore`, hydration-safe). The token is `devToken(uidFromEmail(email), email, true)` and the uid is a colon-free slug. localStorage access is wrapped in try/catch.
- **Admin** (route group `app/admin/(console)` holds the auth gate + sidebar; `/admin/login` sits outside it): unauthenticated users are redirected to `/admin/login?next=…`; logout is in the sidebar; there is a mobile menu toggle.
  - Dashboard: 12 stat cards covering every `DashboardStats` field (MRR uses each currency's own decimal places, e.g. JPY has none). Cards link to filtered lists. A local vs BYOK split bar shows today's tasks.
  - Leads: search, status + RAM filters and pagination are all kept in the URL. Row checkboxes and select-all, "Invite selected", "Invite next N", and "Resend confirmation" (pending leads only), each behind an in-page confirm dialog. CSV export of the current page.
  - Customers: every `CustomerFilter` is a tab, plus search, pagination and all the CustomerSummary columns.
  - Customer detail: profile, licence, 30-day stacked usage chart (SVG), devices with revoke (reason dialog), subscriptions, notes (add), audit history. An action form covers extend_trial / reset_trial / grant_comp / change_plan / suspend / unsuspend / resend_email with a required reason. A danger-zone delete requires typing the email. Every action is validated with `CustomerActionRequest` and confirmed in-page. Export JSON downloads through fetch + Blob, so the Bearer token is sent.
  - Audit log (paginated, payload expandable, target links to the customer) and Dev outbox (emails with clickable links).
  - Every page has loading, empty and error (with retry) states.
- **Cache Components**: every `useSearchParams` / `use(params)` consumer sits inside `<Suspense>`. Pages are server components that export `metadata`. The build is fully static except `/admin/customers/[userId]` (partial prerender).

### Tests

`pnpm --filter @glint/web test`: Vitest + Testing Library + jsdom, 48 tests in 7 files.
- `lib/api.test.ts`: parsing, bearer header, query building, ApiError mapping, non-ApiError bodies, schema mismatch, network failure, missing session, request-body validation, path encoding.
- `lib/auth.test.ts`: uid derivation, sign-in token, invalid input, sign-out, corrupt storage, storage throwing.
- `lib/query.test.ts`, `lib/format.test.ts`: filter parsing, URL building, page reset, money / percent / relative / CSV.
- `components/landing/waitlist-form.test.tsx`: validation errors, submitting → success with UTM, API error.
- `components/admin/customer-actions.test.ts`: request building for every action variant.
- `components/admin/admin-views.test.tsx`: dashboard (+ retry), leads (URL filters, select + invite through the dialog, resend for pending leads only, empty state), customers (tabs), customer detail (action with reason, no stale action resubmitted after a suspend, typed-email delete, error state), outbox.
- Fixtures in `src/test/fixtures.ts` are parsed with the shared schemas at import time, so they can't drift from the contract.

Also verified: `typecheck`, `lint` and `build` all pass. `next start -p 3001` (port 3000 was already in use by an existing `next dev` this agent didn't start, so it was left running) served `/`, `/admin/login`, `/confirm?token=x`, `/unsubscribe`, `/download`, `/privacy`, `/terms` and all admin routes with 200 and the expected titles and text. In the browser: login → `next` redirect → leads page error state while the API is down.

### Deferred

- Real Turnstile and Firebase (placeholders are isolated in `captcha.tsx` and `lib/auth.ts`).
- Full legal copy for `/privacy` and `/terms`.
- Not smoke-tested end to end against the real API (it wasn't running on :8787 during this sprint's test run).

### Known issues

- `next start` warns that it "does not work with output: standalone"; it still serves fine locally. In the container use `node apps/web/server.js` from `.next/standalone` (and copy `.next/static` + `public`).
- The admin gate is client-side only (placeholder). Real protection must come from the API's admin check (and Cloudflare Access / Firebase later).
- `NEXT_PUBLIC_API_URL` is inlined at build time, so a Docker image is tied to one API URL. Either build per environment, or later serve the API under the same origin, or read the URL at runtime.
- "Resend confirmation" sends one request per selected lead (no bulk endpoint).
- The mailer's outbox links are rendered as-is. If the API builds them with a different web origin than the one you're browsing, they open there.

### Integration requirements for the API (not contract changes)

- **CORS**: the browser calls `http://localhost:8787` from `http://localhost:3000` (and later from glint.saurabhsen.com) with `Authorization` and `Content-Type: application/json`. The API must answer the `OPTIONS` preflight and allow those origins, those headers and the GET/POST methods. If it doesn't, every admin call and the waitlist POST fail in the browser, even though the unit tests pass.
- Error bodies must be `ApiError`-shaped so the UI shows the API's message (otherwise it shows "Request failed (status)").

### Contract change requests (`packages/shared`): iteration 1, all applied in iteration 2

1. `waitlist.ts`: `export type MacRam = z.infer<typeof MacRam>;` (only the schema is exported today; web defines `MacRamValue` locally).
2. `api.ts`: `export const DevOutboxResponse = z.object({ emails: z.array(DevEmail) }); export type DevOutboxResponse = z.infer<typeof DevOutboxResponse>;` (web defines it locally in `lib/api.ts`).
3. `api.ts` `CustomerActionRequest`: add `reason: z.string().min(3).optional()` (or required) to `resend_email`, so every admin action is audited with a reason.
4. `entities.ts` `DashboardStats`: add `daily: z.array(z.object({ date: z.iso.date(), leads: z.number().int(), tasks: z.number().int(), localTasks: z.number().int(), byokTasks: z.number().int() }))` for the last 30 days, to drive a dashboard chart.
5. `api.ts` `LeadListQuery`: add `createdFrom: Timestamp.optional()` (and/or `since: z.enum(["today", "week"])`) so the "Leads today / this week" cards can link to an exactly filtered list.
6. Optional: `POST /api/admin/leads/resend-confirmation` with `{ leadIds: string[] }` for bulk resend.
7. Optional: add `export type InviteRequest = z.infer<typeof InviteRequest>` and types for `PageQuery` / `LeadListQuery` / `CustomerListQuery`.

### How to run

```bash
pnpm install
cp apps/web/.env.example apps/web/.env.local   # NEXT_PUBLIC_API_URL=http://localhost:8787
pnpm --filter @glint/web dev                   # http://localhost:3000 (API on :8787)
pnpm --filter @glint/web test                  # vitest run
pnpm --filter @glint/web typecheck && pnpm --filter @glint/web lint && pnpm --filter @glint/web build
```

Admin: open `/admin`, sign in with any email and any password (dev token, admin role). The Dev outbox (`/admin/outbox`) shows confirm and download links after you join the waitlist.

---

## Iteration 2: adopt the contract changes

### Done

- **Shared types replace the local copies.** `MacRam`, `DevOutboxResponse`, `InviteRequest`, `LeadListQuery` and `CustomerListQuery` now come from `@glint/shared`. `LeadFilters` and `CustomerFilters` in `lib/query.ts` are aliases of the shared query types, and `api.leads` / `api.customers` / `api.invite` take them. `ApiClientError.code` is typed `ApiErrorCode | ClientErrorCode | string`, so new API codes can't break the UI.
- **`since` filter.** The "Leads today" and "Leads this week" cards link to `/admin/leads?since=today|week`. The Leads page reads `since` from the URL (unknown values are dropped), sends it to the API, and shows a removable chip ("Signed up today" / "Signed up in the last 7 days"). Removing it keeps the other filters.
- **`resend_email` reason.** The reason the UI already requires is now sent with the request, so it reaches the audit log.
- **30-day dashboard charts** (`components/admin/daily-charts.tsx`, hand-rolled SVG). Leads and tasks are on very different scales, so they are two small-multiple bar charts sharing the x axis, not one chart with two y axes.
  - Leads per day: a single series.
  - Tasks per day: stacked on-device + BYOK, with a legend.
  - The y-axis maximum rounds up to a nearby round number. Hovering a day highlights it in both charts and shows a tooltip with exact values. A "Show as table" view gives exact numbers and screen-reader access.
- The fixtures include `daily` and are still checked against the shared schemas.

### Tests

52 passing (up from 48): `since` parsing and query building, the chip (sent to the API, removed via the URL), dashboard card links, chart rendering with a 30-row table, y-axis rounding, and `resend_email` sending its reason. Typecheck, lint and build pass.

Visual check: a throwaway mock stats server in the scratchpad fed a temporary build (on :3001, since the existing `next dev` on :3000 was left alone). I checked the charts and the linked hover tooltip, and the chip on `/admin/leads?since=week`. I then rebuilt with the default env, so `.next` no longer references the mock. The real API (:8787) wasn't running, so end-to-end integration is still pending; the coordinator will run it.

### Integration notes for the API

- `GET /api/admin/leads` must accept `since=today|week`.
- `GET /api/admin/stats` must return `daily` (30 entries, oldest first). If it doesn't, the dashboard's schema check fails and the whole dashboard shows an "unexpected response" error.
- The CORS requirements above still apply.

### Contract change requests (iteration 2)

None.
