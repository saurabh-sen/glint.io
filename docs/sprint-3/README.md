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
