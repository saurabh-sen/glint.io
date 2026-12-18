# Sprint 3: core agent (notch + Ollama)

Change of plan (11 Nov 2026): auth and the database wait. The focus is the core: a pill → notch agent that runs
on a local Ollama model and does real work on the Mac with coding-agent style tools.

## How it works

```
Pill ──submit──▶ Orchestrator (notch window) ──▶ OllamaProvider ──HTTP──▶ Ollama /api/chat (tools, no streaming)
                     │   ▲                         │
                     │   └──── tool step / final ──┘   escalate_to_cloud ──▶ resolveFallback ──▶ CloudDiversionProvider (TODO)
                     ▼
              TauriToolExecutor ──invoke──▶ Rust: fs_tools.rs, shell.rs, tools.rs (all behind the Allowlist guard)
```

- **The provider is stateless.** Each step rebuilds the chat from the task's prompt and tool calls. The orchestrator owns the loop, the limits, the confirmations and Stop.
- **Tools always run on the Mac.** When a task is handed to the cloud, the cloud model can only ask for tool calls, and the same loop runs them locally.

| Tool | Rust | Asks first? |
|---|---|---|
| `list_dir`, `glob`, `grep`, `find_file`, `read_file` (line ranges) | `fs_tools.rs`, `tools.rs` | No |
| `write_file`, `edit_file` (exact match, must be unique), `rename_move` | `fs_tools.rs`, `tools.rs` | Yes |
| `bash` (`/bin/zsh -lc`, no stdin, timeout kills the process group, output capped) | `shell.rs` | Only if not read-only |
| `open`, `point_at` | `tools.rs`, `lib.rs` | No |

- **Read-only commands:** `ls`, `cat`, `git status`, `find` without `-exec`/`-delete`, and so on, with no `; & > < $ \``. They run without asking. The rule lives in both `shell.rs` (enforced) and `core/permissions.ts` (UI). Keep the two in step.
- **Always refused:** `sudo`, `rm -rf /` or `~`, disk erase or format, fork bombs, `curl … | sh`.
- **Allowed folders** (Settings): every file-tool path, and bash's working folder, must be inside one.
  - **Bash arguments are not confined.** A read-only command such as `cat ~/.ssh/config` runs without asking from any path.
  - `open` with a URL also runs without asking.
- **Limits** (`packages/shared/src/tasks.ts`): 25 tool calls and 10 minutes of running time. The clock pauses while Glint waits for the user.
- **Confirmation box:** Confirm, "Allow for this task" (no more prompts until the task ends) or Cancel.
- **Stop:** every task has one. It also kills a running bash command's process group (`tool_cancel`).
- **edit_file and line numbers:** small models often copy `read_file`'s `N<tab>` line-number prefixes into `old_string`. `edit_file` strips them and retries once.

## Local mode

`Settings.localMode` defaults to **true**: no sign-in, plan or licence. Every task goes to Ollama.
TODO(auth): turn the default off and restore the gate in `Notch.tsx → resolveProvider` when auth and the DB land.

## Run it

```sh
brew install ollama            # or the Ollama.app from ollama.com
ollama serve                   # not needed if the Ollama.app is running; Glint doesn't start it
ollama pull qwen3:8b           # default model; qwen2.5-coder:7b and llama3.1:8b also do tool calling
pnpm dev:desktop
```

In local mode the main window doesn't open on its own. Open Settings from the tray icon → Settings….
1. Add a folder under **Allowed folders** (for example `~/personal/projects`).
2. Under **On-device engine**, check that the server connects and the model is installed.
3. Press ⌥Space → Glint and type a task.

## Open TODOs
- `TODO(cloud-diversion)` in `core/ollama.ts`, `core/orchestrator.ts` and `windows/Notch.tsx`: a real cloud provider behind `resolveFallback`.
- Follow-up messages on a finished task (a conversation instead of one-shot tasks).
- Streaming tokens to the notch.
- Attachment contents to the model.
- The model is only told the names of attached files.

## Notch island (`src-tauri/src/notch.rs`, `windows/Notch.tsx`, `core/notchState.ts`)

- **Window.** A fixed 640×540 pt transparent window.
  - It sits at window level 27 (above the menu bar) and is centred on the notch display.
  - Size comes from `safeAreaInsets` and `auxiliaryTop*Area`. Displays without a notch get a virtual 185×32 notch.
  - The window never resizes. All animation is CSS: width, height and radius on one element, opacity for the glow, and an `@property` colour cross-fade.
- **Mouse.** The window is click-through. A Rust thread polls the cursor (~60 Hz) against the hit rect the UI sends with `notch_set_hit`. It captures the mouse only while the cursor is inside, and emits `glint://notch-hover`.
- **States** (`summarize`):

| State | Glow | Line under the notch |
|---|---|---|
| idle | soft lavender, breathing | none |
| pending | yellow | "n pending task(s)" |
| new results, all passed | green | none |
| new results, some failed | green | "● 3 ● 1 failed" |
| new results, all failed | red | "● n failed" |

  Opening the notch marks results as seen, which returns it to idle.
- TODO: re-place the window when displays change. For now it is placed once at startup and again on each `notch_geometry` call.

### Live Island (chosen design, 12 Nov 2026)
- **Closed:**
  - **Idle:** the notch with a cyan/yellow glow.
  - **Pending:** ears beside the notch: a spinner, or a pulsing dot when a task needs you, on the left; the elapsed time on the right. A line under the notch says "n pending tasks" or "1 task needs you".
  - **Finished:** a 3 s peek that shows the headline, then the green or red state.
- **Open:**
  - **Size:** 560 pt wide. Height follows the content between 300 and 380 pt, then the panel scrolls.
  - **Sections:**
    - **Needs you:** inline Run/Apply, Allow all and Skip buttons; ⏎ confirms.
    - **Running:** the live step and elapsed time; Stop appears on hover.
    - **Done:** a one-line answer per task. Only 3 show until "Show all".
  - **Clicking a row** opens its detail.
- **Opening and closing:**
  - Opens after 120 ms of hover intent.
  - Clicking inside pins it open.
  - It closes on mouse-out (unless pinned), Esc, or a click in another app.
- **Code:** sizes in `core/notchState.ts`, row text in `core/taskText.ts`.

## Dictation and sticky notes (29 Nov 2026)

### Speech to text (`src-tauri/src/speech.rs`, `src-tauri/swift/GlintSpeech.swift`, `app/useDictation.ts`, `core/speech.ts`)
- **macOS 26+: Apple's SpeechAnalyzer + SpeechTranscriber** (`.progressiveTranscription`). It's a Swift-only API, so `build.rs` compiles `swift/GlintSpeech.swift` into a static library with `xcrun swiftc` and links the Swift runtime (`/usr/lib/swift`). Rust talks to it through 4 C functions and one callback.
  - It needs only the Microphone permission (verified 29 Nov: transcribing a file from a terminal asked for nothing).
  - The first use of a language downloads its model through `AssetInventory`; the UI shows "Downloading the speech model (once)…" (a `preparing` event).
  - Building needs Xcode Command Line Tools with the macOS 26 SDK, on CI too.
- **Older macOS: `SFSpeechRecognizer`** with `requiresOnDeviceRecognition = true`. Also needs Speech Recognition permission. If on-device recognition isn't available for the user's language, it fails with `no-on-device` and tells them to turn on Dictation in Keyboard settings.
- Nothing is sent to Apple's servers by either engine. The mic comes in through `AVAudioEngine`.
- Permissions are asked on first use only. The usage strings are in `src-tauri/Info.plist` (merged into the bundle and embedded in the dev binary).
- Commands: `speech_start` (returns a session id, rejects with `{ code, message }`), `speech_stop` (a `final` event follows), `speech_cancel` (a `stopped` event follows). Events: `glint://speech` with `{ session, owner, kind: partial | final | level | error | stopped, text, level }`; `owner` is the window label, so only the window that started it reacts.
- One session at a time: starting a new one cancels the old.
- Auto-stop: 2.5 s after the last change once something was said, or 8 s if nothing was said (`core/speech.ts`).
- Where it's used: the mic button in the pill and in each note. Radial → Dictation opens the pill already listening. Partial text streams into the editor at the caret, and the editor is read-only until the dictation ends.
- TODO(dictate-anywhere): type the transcript into the app the user was in (through the Accessibility code in `selection.rs`) instead of only into the pill.
- When the app is signed with the hardened runtime, it needs the `com.apple.security.device.audio-input` entitlement, or the mic stays silent.

### Sticky notes (`src-tauri/src/notes.rs`, `windows/Note.tsx`)
- One borderless, transparent window per note, labelled `note-<id>` (`capabilities/default.json` allows `note-*`).
- Rust owns the notes (`notes.json` in the app data dir). Windows patch only their own note (`note_update`), so two windows can't overwrite each other. Moves and resizes are tracked from window events. A background thread saves at most about once a second, and once more on quit.
- Entry points: Radial → Notes (new note at the cursor), tray → New Note / Show Notes, ⌘N inside a note. All notes reopen at startup.
- Pinned notes float on top (the floating level, still below the radial and pill). Delete asks once ("Delete?") unless the note is empty.

## Computer use, phase 1: driving apps through Accessibility (17 Dec 2026)

Glint can now work inside other apps, like Skydive and Freefall: it reads an app's window as text and clicks,
types and presses keys there. It works with any model that can call tools, including text-only Ollama models,
because nothing is a screenshot yet.

### Tools (`src-tauri/src/ui.rs`, the model's descriptions in `core/ollama.ts → TOOL_SPECS`)

| Tool | What it does | Asks first? |
|---|---|---|
| `ui_tree(app?)` | Numbered list of the front window's elements, plus the menu bar: `[12] Button "Send" (840,612 80×28)`. Default app: the one in front, else the one the user was in when they pressed ⌥Space. | No |
| `ui_click(id)` | Presses the element (`AXPress`: no mouse movement). Rows, cells and web text without a press action get a real mouse click at their centre. | Yes |
| `ui_type(text, id?, replace?)` | Focuses the field and types (keyboard events to that app; a newline is Return), or sets the field's value with `replace`. | Yes |
| `key_press(keys)` | One shortcut or key: `cmd+t`, `cmd+shift+n`, `return`, `escape`, `down`, `page_down`. | Yes |

- **Snapshots.** Each `ui_tree` keeps the listed elements (retained AX references) until the next one, so ids from an older snapshot fail with "call ui_tree again". The model gets only the latest snapshot in full; older ones are stubbed (`trimSnapshots`), so a long task fits Ollama's context.
- **Electron apps** (Slack, VS Code, Discord) build their tree when Glint sets `AXManualAccessibility`. Menus: a closed menu's items aren't listed; an open one's are.
- **Limits:** 250 elements and 6,000 visited nodes per snapshot; 2.5 s per snapshot; 4,000 characters per `ui_type`. `MAX_TOOL_CALLS` is now 60, because driving an app takes many small steps.

### Safety (enforced in Rust, whatever the model says)
- Every action needs `confirmed`. The notch names the element from the latest snapshot ("Confirm: click Button "Send" in Mail"), and "Allow for this task" skips the rest of the task's questions.
- **Always asks, even in automatic mode or after "Allow for this task"** (`permissions.ts → alwaysAsk`):
  - clicking anything labelled send, delete, remove, trash, pay, buy, order, post, publish, submit, share, reply, sign out, quit or unsubscribe;
  - clicking an element missing from the latest snapshot;
  - Return, ⌘⌫, ⌘Q and ⌘W;
  - typed text that contains a line break.
- Glint never acts on its own windows, and never reads or types into password fields: not by element, not when the focused field is one, and not with shortcuts like ⌘V.
- A fallback mouse click puts the pointer back where the user left it.
- **Takeover.** Before each action Glint waits for the keyboard and mouse to be still for 0.6 s (up to 3 s). If the user keeps using them, the action is refused and the model is told to stop.
- **Needs the Accessibility permission.** Without it the tools tell the model to call `ask_permission` with `accessibility`. Dev builds can lose the permission after a rebuild, because the binary's identity changes. Remove Glint from the list and add it again.

### Choosing the model (Settings → Brain)
- **Options.** On this Mac (Ollama, the default), Claude (your Anthropic key), OpenAI-compatible (OpenAI, OpenRouter, Groq, DeepSeek; set the API address), or Kimi. The key is saved with the other BYOK keys (`secretStore`, a 0600 file for now; Keychain is still a TODO) and is sent only to that provider.
- **Code.** `core/cloud.ts`: `ClaudeProvider` (official `@anthropic-ai/sdk`, routed through Tauri's HTTP client) and `OpenAiCompatibleProvider` (`/chat/completions`). `Notch.tsx → resolveProvider` picks one in local mode. With Ollama as the brain, a saved key also serves the local model's `escalate_to_cloud` hand-off.
- **Claude Opus 5.5 specifics.** Thinking can't be turned off, so speed is set with effort (Settings → Thinking, default low). One tool call per step (`disable_parallel_tool_use`); no forced `tool_choice` (400 on this model). Each provider instance serves one task and replays Claude's own turns, thinking blocks included, unchanged; the system prompt is fixed for the task. Snapshots are not trimmed for Claude, because editing earlier turns breaks thinking-block binding and the prompt cache. Automatic prompt caching (`cache_control`) covers the system prompt, the tools and the earlier steps.
- **Claude Auto** (`core/route.ts`). `pickTier` (instant rules, no model call) splits each request into actions ("open Brave and then YouTube" is 2) and starts it on the tier of its hardest action: Haiku 5.5 for quick actions (open, go to, click, press, search, questions), Sonnet 5.5 for writing (write, reply, draft, create, rename), Opus 5.5 for analysis, reports, spreadsheets, charts, code, 4+ actions that include writing, attachments or 400+ characters. Every chat message is a new task, so each request is sorted on its own: a quick request after a complex one goes back to Haiku. `shouldEscalate` moves it up, never down, after 2 failed steps in a row, a repeated step, a step budget (Haiku 8, Sonnet 20), an empty answer, or when the model calls `ask_stronger_model`. The tools and system prompt are the same on every tier, so earlier turns and their thinking blocks are replayed unchanged after a move (Opus 5.5 reads Haiku 5.5 and Sonnet 5.5 blocks). Each move starts with a cold prompt cache. The story shows the route and the speed per model.
- **Speed.** Each finished task's story ends with model calls, model time, output tokens and the share of input read from the cache. Every request is also logged to the notch window's console (`[glint] Claude · … step N: … ms`).
- **HTTP.** `capabilities/default.json` allows api.anthropic.com, api.openai.com, api.moonshot.ai/.cn, openrouter.ai, api.groq.com and api.deepseek.com. Any other provider's host must be added there.

### Saved steps (`core/recipes.ts`)
- **What's saved.** When a task finishes using only `open`, `ui_tree`, `ui_click`, `ui_type` and `key_press`, its successful steps are saved under the normalised request. `ui_tree` steps and failed attempts are left out. Clicks and typing into a field are saved by target (`{app, "Button \"Reload\"", nth}`), not by id. Never saved: tasks that used any other tool (mail, files, web, shell: their answers change), typed text over 60 characters or with line breaks (composed content), or more than 25 steps.
- **Replay.** `RecipeProvider` sits between `QuickActionProvider` and the model. On an exact (normalised) match, it emits the saved steps through the orchestrator, so confirmations, `alwaysAsk`, the idle check and the takeover rule still apply. A targeted step first emits `ui_tree` (up to 3 tries, 0.7 s apart) and clicks the element's new id. A missing target, a failed or skipped step, or anything unexpected hands the task to the model. The model's `ClaudeProvider` receives the steps already done as `<steps-already-done>` text, not as tool turns without thinking blocks. The task is then saved again from the path that worked.
- **Reworded requests.** If no exact match exists but saved recipes share at least half of the request's keywords (`candidates`), Claude Haiku 5.5 (thinking off, 16 tokens) is asked which routine does exactly this, or none. This happens only when the brain is Claude or Claude Auto. A pick also saves the new wording, so next time it's an exact match. With Ollama or OpenAI-compatible brains, only exact matches replay.
- **Limits.** At most 200 recipes and 1 MB in the `recipes` document. Entries unused for 30 days are forgotten, and the least recently used go first. A recipe is dropped after 2 replays that fell back to the model. Settings → Saved steps has the switch, the list and Clear.

### Check it by hand
- `cargo test --lib ui::live -- --ignored --nocapture` prints Finder's snapshot. It only reads, but the terminal needs the Accessibility permission.
- In the app: open TextEdit with a new document, then ⌥Space → Glint and type "type hello world in TextEdit".

### Next phases
2. Screenshots for vision models: an image channel in `ToolCall`, plus Screen Recording permission. This is the fallback for apps with poor Accessibility, such as canvases, games and some web content.
3. Guide mode: point, highlight and draw on screen without acting. This builds on `point_at`, which only emits coordinates today.
4. Voice: push to talk straight into a task, using the existing dictation.
5. Scrolling, dragging, and the overlay that shows where Glint will act.
