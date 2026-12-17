# Glint: friends beta (local model only)

Glint is an AI companion that lives in the MacBook notch. In this beta everything runs on your Mac:
- A free local model (Ollama) does the thinking.
- Web search goes through DuckDuckGo, with no account or key.
- There's no sign-up, no licence and no payment, and nothing is sent to a Glint server.

## What you need

- A Mac with Apple Silicon (M1 or later), on a recent macOS. Liquid Glass looks best on macOS 26+; older versions get a solid black island.
- 16 GB of memory for the default model (`qwen3:8b`, about a 5 GB download). With 8 GB, use `qwen3:4b` (step 2).
- About 6 GB of free disk space.

## 1. Install Ollama (the local model runner)

Download it from https://ollama.com/download, open it, and leave it running (it sits in the menu bar).

## 2. Download the model

In Terminal:

```sh
ollama pull qwen3:8b      # 16 GB Macs (recommended)
# or, on 8 GB Macs:
ollama pull qwen3:4b
```

If you use `qwen3:4b`, pick it later in Glint → Settings → On-device engine → Model.

## 3. Install Glint

1. Open `Glint_0.1.0_aarch64.dmg` and drag **Glint** to **Applications**.
2. The beta isn't signed by Apple yet, so macOS blocks it the first time. To allow it, run this once in Terminal:
   ```sh
   xattr -dr com.apple.quarantine /Applications/Glint.app
   ```
   Or: open Glint once, then go to System Settings → Privacy & Security, scroll down and click **Open Anyway**.
3. Open Glint. A glow appears around the notch. On a Mac without a notch, the island sits at the top centre of the screen.

## 4. Permissions (macOS asks once)

- **Accessibility**: lets Glint read the text you have selected when you press ⌥Space, so you can ask about it. Allow it in System Settings → Privacy & Security → Accessibility.
- **Automation / Finder**: only when you ask for system actions (for example "empty the trash"). Glint asks you first.
- **Microphone**: the first time you dictate. Speech is turned into text on your Mac by Apple's SpeechAnalyzer (macOS 26+); audio never leaves your Mac. The first time, macOS downloads the speech model for your language once (Glint says so while it does).
- **Speech Recognition**: only on macOS older than 26, where Glint uses Apple's older on-device recognizer. If it says on-device recognition isn't ready, turn on Dictation in System Settings → Keyboard once.

## How to use it

- **⌥Space** (Option + Space) opens the menu at your cursor. Press Enter (or click Glint) for the chat box.
- Type a request and press Enter. The answer appears in the chat; ask follow-ups in the same chat.
- Things to try:
  - "how much space does my Downloads folder use"
  - "compare sizes of my Desktop, Documents and Downloads as a table"
  - "what is 1 USD in INR today" (web search)
  - "open Calendar"
  - select some text in any app, press ⌥Space → Glint, and type "summarise this"
- Hover the notch for about half a second to see running and finished tasks.
- **Dictation:** ⌥Space → Dictation (or the mic button in the chat box) and speak. Glint stops by itself when you pause; Enter finishes now, Esc cancels. The text lands in the chat box so you can edit it before sending.
- **Sticky notes:** ⌥Space → Notes makes a new note at your cursor. Type, or press its mic and speak. Hover a note for its tools: colour, pin (float on top), new note (⌘N) and delete. Notes stay where you put them, even after a restart. The menu-bar icon has New Note and Show Notes.
- Anything that changes files, or runs a command that isn't read-only, asks you first. To skip the questions, set Settings → Approvals to automatic.
- Glint only works inside its allowed folders: Documents, Desktop and Downloads by default. Add more in Settings → Allowed folders.
- Chats are stored only on your Mac (`~/Library/Application Support/app.glint.desktop/`).

## If something's off

- **"Ollama isn't reachable"**: open the Ollama app (or run `ollama serve`).
- **"model isn't installed"**: run the `ollama pull` command from step 2.
- **The first answer is slow (10–30 s)**: the model is loading into memory. Later answers are much faster.
- **⌥Space does nothing**: another app may own that shortcut (Raycast, Alfred, a keyboard switcher). Quit it or change its shortcut.

## Feedback I'd love

What you asked, what you expected, what happened, and roughly how long it took. Screenshots of anything odd are gold.
