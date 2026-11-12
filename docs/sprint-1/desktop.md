# Sprint 1: Desktop (apps/desktop)

Owner: Desktop agent. Stack: Tauri v2 (Rust) + React 19 + Vite + TypeScript. Contracts: `@glint/shared`.

## Architecture at a glance

| Layer | Where | Language |
| --- | --- | --- |
| App shell: activation policy Accessory, tray menu, windows, global shortcut, window positioning | `src-tauri/src/lib.rs`, `src-tauri/src/windows.rs` | Rust |
| Path guard (allowlist, canonicalize, symlink escapes) | `src-tauri/src/guard.rs` | Rust |
| Tools: `find_file`, `open`, `rename_move`, `read_text`, `point_at` | `src-tauri/src/tools.rs` | Rust |
| System info: device hash (IOPlatformUUID + salt), RAM (sysctlbyname), chip | `src-tauri/src/system.rs` | Rust |
| Placeholder secret file (0600) + JSON settings/tasks store | `src-tauri/src/storage.rs` | Rust |
| Orchestrator, providers (MockLocal, MockByok), router | `src/core/` | TS (pure, unit-tested) |
| Licence verifier (Ed25519 JWS), API client, model manager | `src/core/` | TS (pure, unit-tested) |
| Tauri bridge (invoke/events) | `src/bridge/` | TS |
| UI per window (routing by window label) | `src/windows/` | React |

Windows: `main` (onboarding / settings / paywall), `radial` (transparent, at cursor), `pill` (centered),
`notch` (transparent, top-center, always on top). The **single orchestrator instance lives in the notch window**
(it is always alive); the pill sends `glint://submit` events to it.

## User stories and acceptance criteria

1. **Trigger and radial menu.** As a user I press Option+Space anywhere to open a radial menu at my cursor.
   - [ ] (manual) Option+Space (press only, not release) shows the radial centred on the cursor, focused.
   - [ ] (manual) Three items: Glint, Dictation (coming soon, disabled), Notes (coming soon, disabled). Hover highlights.
   - [ ] (manual) Arrow keys move the highlight, Enter selects, click selects, Esc or blur closes.
   - [ ] (manual) Haptics/sound call a no-op `feedback()` hook. Fn+click CGEventTap seam is marked TODO in Rust.
2. **Glint pill.** As a user I type a prompt with my selected text as context and up to 2 attachments.
   - [ ] (manual) Pill appears centred, input focused; selected text shown as a context chip (placeholder: clipboard-free, empty for now, TODO accessibility API).
   - [x] Max 2 attachments, each ≤ 5 MB; violations show inline errors.
   - [ ] (manual) Enter submits: pill plays a bounce-out and hides; the task appears in the notch. Esc closes.
3. **Notch panel.** As a user I see my tasks at the top-centre of the screen.
   - [ ] (manual) Collapsed: small pill with the latest headline and a dot coloured by `statusColour` (glow while running, green, yellow, red); a count badge when several finished.
   - [ ] (manual) Glowing animated border while any task is running.
   - [ ] (manual) Hover expands to a list; clicking a task shows detail: story, result, tool calls, On-device/BYOK badge.
   - [ ] (manual) `needs_input` tasks show Confirm / Cancel for file changes.
   - [ ] (manual) Collapsed window is shrunk to the pill size (instead of click-through, which would kill hover).
4. **Orchestrator guardrails.** As a user I get safe, bounded behaviour.
   - [x] Tasks are queued and run one at a time through an `LlmProvider`.
   - [x] More than `MAX_TOOL_CALLS` (3) → `too_complex` "Too complex for beta".
   - [x] Over `TASK_TIMEOUT_MS` (15 s) of running time → `too_complex` "Too complex for beta"; late results ignored. The clock pauses while waiting for the user.
   - [x] `rename_move` (any file change) → `needs_input`; confirm resumes, cancel finishes the task without changes.
   - [x] Router picks `MockLocalProvider` for `on_device`, `MockByokProvider` for `byok`.
5. **Tools.** As a user, Glint can only touch allowlisted folders.
   - [x] Every path goes through the Rust guard: canonicalize, reject outside allowlist (incl. symlink escapes, `..`, prefix tricks like `~/Documents2`).
   - [x] `find_file`: bounded depth (4) and results (20), no symlink following.
   - [x] `open`: allowlisted paths (never apps, installers, scripts or executables found there), `.app` bundles in /Applications, and http/https/mailto URLs only.
   - [x] `rename_move`: inside allowlist only, never overwrites, only invoked after confirmation.
   - [x] `read_text`: ≤ 64 KB UTF-8 files.
   - [x] `point_at`: emits coordinates to the UI (overlay later). No shell anywhere.
6. **Onboarding.** As a new user I sign in, learn permissions, choose a plan, and do a tutorial.
   - [ ] (manual) Sign in (placeholder): email + invite code → `devToken(uid, email)` → `POST /api/session` → device register.
   - [ ] (manual) Permissions explainer screen (Accessibility, Screen Recording: explained, not requested yet).
   - [ ] (manual) Plan: BYOK (provider + key, stored via `SecretStore`, never logged) or On-device (RAM check → tier → simulated download with progress → `POST /api/trial/start`). Intel → steered to BYOK.
   - [ ] (manual) 30-second tutorial screen.
   - [ ] (manual) API unreachable → clear offline/error banner, never a crash.
7. **Licence.** As the app, I keep working offline until my licence expires.
   - [x] Fetch `POST /api/licence/token`; verify the EdDSA JWS with the returned public key; parse `LicenceClaims`; reject tampered, wrong-alg, wrong device and expired tokens.
   - [x] Cache the token; re-verify on load; refresh every 24 h; heartbeat with counts only.
   - [ ] (manual) On-device trial expired → paywall: Upgrade (`POST /api/checkout`, open URL) or Use my own key instead.
8. **Settings.** Plan, BYOK key (masked), allowlisted folders (add/remove), sign out.

Legend: [x] = proven by automated tests or the build; [ ] (manual) = implemented, verify with the manual steps below.

## Task list

Rust
- [x] Cargo deps: tauri features `tray-icon`, `macos-private-api`; `tauri-plugin-global-shortcut`, `tauri-plugin-http`; `sha2`, `hex`, `walkdir`, `libc`; dev `tempfile`.
- [x] Windows in `tauri.conf.json`; capability covering all labels.
- [x] Accessory policy, tray menu, hide-on-close, prevent exit except Quit.
- [x] Global shortcut Option+Space → show radial at cursor (`TODO(fn-trigger)`); verify the behaviour manually.
- [x] Commands: `show_pill`, `hide_window`, `open_main`, `notch_set_expanded`, tools, system info, storage.
- [x] `guard.rs` + `cargo test`; `cargo clippy` clean.

TypeScript
- [x] `src/core/orchestrator.ts`, `providers.ts` (incl. router `pickProvider`), `licence.ts`, `apiClient.ts`, `modelManager.ts`, `secretStore.ts`.
- [x] vitest suites for orchestrator, licence, API client, model tiers.
- [x] UI windows: radial, pill, notch, main (onboarding, settings, paywall).

## Review (end of sprint 1)

### Done
- Everything above is implemented. The core logic is proven by automated tests. Window and UI behaviour has not been exercised yet: the built app launched for 8 s without panicking, which proves no window behaviour. Verify it with the manual steps.
- **Shell (Rust).**
  - Accessory activation policy (no Dock icon).
  - Tray menu: Open Glint, Settings…, Quit Glint.
  - Four windows declared in `tauri.conf.json`. They hide on close, and the app quits only from the tray.
  - The radial hides on blur.
  - `macOSPrivateApi` is on because transparent windows need it.
- **Trigger.** `tauri-plugin-global-shortcut` registers Option+Space from Rust and acts on press only. The seam for Fn+click is marked `TODO(fn-trigger)` in `lib.rs` / `windows.rs`.
- **Guard and tools (Rust).**
  - `guard.rs` canonicalizes paths and roots and compares component-wise. It rejects symlink escapes, `..`, prefix siblings and dangling-symlink targets, and requires rename sources to be strictly inside an allowed root and not a symlink.
  - `find_file` has depth 4, at most 20 results, at most 20k entries visited, no symlink following, and skips hidden files.
  - `open` accepts only http/https/mailto, `.app` bundles in /Applications, or allowlisted paths. It refuses apps, installers and scripts (`.app`, `.pkg`, `.command`, `.sh`, `.scpt`, `.workflow`, `.dmg`, …) and any file with an executable bit, so a file in Downloads can never run code. It rejects `file:`, other schemes and `-` prefixes, and goes through the opener plugin.
  - `rename_move` requires `confirmed=true` and uses `renamex_np(RENAME_EXCL)`, so it never overwrites atomically.
  - `read_text` reads only UTF-8 files up to 64 KB.
  - `point_at` emits `glint://point-at`.
  - There is no delete tool and no shell.
  - Allowed folders can be edited in Settings. Each must be strictly inside $HOME and not $HOME itself.
- **System (Rust).**
  - The device hash is SHA-256(`glint-device-v1:` + IOPlatformUUID). That UUID comes from the single fixed `/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice` query.
  - RAM, chip and OS version come from `sysctlbyname`, with no subprocess.
- **Storage (Rust).** `settings`, `tasks` (last 50) and `licence` are JSON docs in the app data dir (`~/Library/Application Support/app.glint.desktop`). BYOK keys go in `secrets.json` (mode 0600) behind the TS `SecretStore` interface (`TODO(keychain)`).
- **Orchestrator (TS, `src/core/orchestrator.ts`).**
  - Pure and injectable (provider resolver, tool executor, clock).
  - Runs tasks one at a time (FIFO), and a task waiting for confirmation does not block the queue.
  - Enforces MAX_TOOL_CALLS, checked before appending, so `toolCalls` never exceeds 3.
  - Enforces TASK_TIMEOUT_MS of running time. The clock pauses during `needs_input`, and late results are ignored.
  - `rename_move` → `needs_input` → `respond(id, true|false)`.
  - The single instance lives in the notch window. The pill sends `glint://submit`.
- **Providers.**
  - `MockLocalProvider` and `MockByokProvider` share a deterministic script.
  - Canned prompts: find, open, rename, read, "where do I click", organise (needs more than 3 tools), and slow (20 s, so it times out).
  - BYOK requires a saved key and makes no network calls.
  - Router: `pickProvider(plan)`.
- **API client and licence.**
  - Typed client for every desktop endpoint, with zod parsing. Errors are `offline` / `http` / `invalid_response`, each with a user message.
  - In the app it uses `tauri-plugin-http`, so there is no CORS dependency.
  - The EdDSA JWS verifier (@noble/ed25519) checks: alg, signature, the `LicenceClaims` schema, `exp` and device.
  - `LicenceManager` caches the token, re-verifies it on every load, refreshes after 24 h, and falls back to the cache while offline.
  - Heartbeat sends counts only (tasks finished since the last beat).
- **Model manager.**
  - RAM check: Intel or under 8 GB → BYOK; 8 GB → about 4B; 16 GB or more → about 8B. The API manifest is used when it is reachable.
  - Simulated download with progress, then `POST /api/trial/start`, then a licence fetch.
- **UI.**
  - Radial: hover, arrow keys, Enter, click and Esc; disabled "coming soon" items shake.
  - Pill: attachment limits, bounce-out on submit.
  - Notch: idle, collapsed, hover-expanded and detail states. Glowing border while running, coloured dot, unseen-finished count, Confirm/Cancel, On-device/BYOK badge.
  - Main window: onboarding (sign in → permissions → plan → BYOK key or on-device download → 30 s tour), Settings (plan, key, folders, licence, sign out) and Paywall (Upgrade → checkout URL, or "Use my own key instead").
  - Offline and error banners with Retry.
- **Tests.**
  - vitest: 50 tests (orchestrator, licence/entitlement/manager, API client, model tiers/download, secrets, scripted provider).
  - `cargo test`: 26 tests (guard, tools, storage, system).
  - `cargo clippy --all-targets -- -D warnings` is clean.
  - `tauri build --debug --bundles app` produces `target/debug/bundle/macos/Glint.app`.

### Deferred
- Fn + click trigger (CGEventTap Swift plugin); real haptics/sounds (`feedback()` is a no-op).
- Selected-text capture via the Accessibility API (the pill shows a context chip when it is set; for now it is always empty).
- The real `point_at` overlay (the event is emitted; nothing listens yet besides the task result).
- llama.cpp sidecar and real BYOK providers. Attachment contents are not passed to providers yet (only name and size).
- Real model download (stream from the manifest URL, verify sha256, resume).
- Keychain-backed `SecretStore`; SQLite instead of JSON docs.
- Firebase sign-in (currently `devToken(uid, email)` with uid = `u_<email slug>`).
- Trash-based delete tool (beta has no delete at all).
- The production licence public key built into the app. The dev build trusts the `publicKey` returned by `/api/licence/token`; see the contract change requests.

### Known issues
- The **notch sits just under the menu bar** on most Macs. It uses a normal always-on-top level, not a level above the menu bar.
- The collapsed notch is a small window; it is **not click-through**. We shrink the window instead, because click-through would kill hover-to-expand.
- **Placeholder sign-in identity.** The uid is derived from the email, so the same email always maps to the same uid.
- **Permission prompts.** The first `find_file` in ~/Documents, ~/Desktop or ~/Downloads triggers the macOS privacy (TCC) prompts for those folders. Expected.
- **Hidden webviews.** The main window loads hidden at start. If onboarding isn't finished, it opens itself.
- **Pill blur.** The pill does not hide on blur, so the file picker can open. Esc closes it.
- **Notch timers.** The orchestrator runs in the notch webview. If macOS throttles the timers of a window that is visible but in the background, timeouts may fire late. They will still fire.
- **Root files touched.**
  - `cargo add` updated the root `Cargo.lock`.
  - `pnpm add` updated the root `pnpm-lock.yaml`.
  - The build output lands in the root `target/`.

### Contract change requests (packages/shared)
1. **`LicenceClaims.trialEndsAt`:** use `Timestamp` (`z.iso.datetime({ offset: true })`) instead of `z.iso.datetime()`. Today a token whose `trialEndsAt` carries a `+00:00` offset fails schema validation in the app, while every other timestamp in the contract accepts offsets.
2. **Document the JWS format next to `LicenceTokenResponse`.** It matches `apps/api/src/adapters/licence.ts` today. The desktop app assumes:
   - header `{"alg":"EdDSA","typ":"JWT"}`
   - base64url (no padding) for all three parts
   - signature over `ASCII(header.payload)`
   - `publicKey` is standard base64 of the raw 32-byte key
   - `exp` / `iat` are in seconds.
3. **Add `LICENCE_PUBLIC_KEY_PROD` (base64) to `licence.ts`.** Then the app can pin the production key and stop trusting the key returned by the API outside dev.
4. **Add a `HeartbeatResponse = Ok` comment** to `api.ts`, and say whether heartbeat counts are deltas since the last beat (what the app sends) or lifetime totals.
5. **Add `TOO_COMPLEX_HEADLINE = "Too complex for beta"` and `FILE_CHANGING_TOOLS = ["rename_move"]` to `tasks.ts`**, so web/admin copy and the desktop app agree.
6. **Request for the API agent (not shared):** `/api/session` should return a clear `ApiError` code such as `invite_required` or `invite_invalid`, which the sign-in screen shows verbatim. The desktop uses `tauri-plugin-http`, so CORS for `tauri://localhost` is **not** required.

### Manual test steps
1. Start the API: `pnpm dev:api` (port 8787). Optionally get an invite code: join the waitlist on the web app, invite from /admin, then read the code via `GET http://localhost:8787/api/dev/outbox`.
2. Start the desktop app with either:
   - `pnpm dev:desktop`, which is `pnpm --filter @glint/desktop tauri dev`. Set `VITE_API_URL` to use another API.
   - or `open target/debug/bundle/macos/Glint.app` after `pnpm --filter @glint/desktop tauri build --debug --bundles app`.
3. There is no Dock icon. Look for the Glint icon in the menu bar and the small notch at the top-centre ("Glint · ⌥Space"). The onboarding window opens on first run.
4. Sign in with the invited email and its code.
   - With the API stopped, you should see the yellow "offline" banner with Retry, and no crash.
5. Walk through Permissions → choose a plan:
   - **BYOK:** pick Anthropic and paste any `sk-ant-…` string of 20+ characters.
   - **On-device:** check RAM and tier → "Download & start trial" (5 s simulated) → the trial starts → the tour.
6. Press **Option+Space** anywhere. The radial appears at the cursor.
   - Try hover, ←/→ then Enter, and Esc.
   - Dictation and Notes show "coming soon".
   - Choose Glint and the pill opens.
7. Try these prompts in the pill and watch the notch (hover it to expand; click a task for its detail):
   - `find invoice` or `find <part of a filename in ~/Documents>` → green.
   - `open github.com`, `open Notes` → opens.
   - `rename <file>.txt to <new>.txt` → yellow "Confirm: rename…". Hover the notch, open the task, then Confirm (renames, never overwrites) or Cancel (nothing changes).
   - `organise my downloads` → red "Too complex for beta" after 3 steps.
   - `slow anything` → red "Too complex for beta" after 15 s.
   - `where do I click to export` → "Look where I'm pointing".
   - Submit several quickly → a count badge appears when more than one finished task hasn't been seen.
8. In Settings (tray → Settings…):
   - add `~/Projects` (must exist), then remove it;
   - adding `/` or `~` is refused;
   - "Refresh licence"; sign out.
9. Paywall: expire the trial from /admin (or let the API return `status: "expired"`), then run a task. The task fails with "Your On-device trial has ended" and the paywall opens: Upgrade (fake checkout URL) or "Use my own key instead".
10. Quit from the tray (Quit Glint).
