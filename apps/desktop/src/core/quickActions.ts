import type { LlmProvider, ProviderInput, ProviderStep } from "./types";

/**
 * Commands simple enough to run without the model: "open calendar", "launch Safari", "open github.com",
 * "open my downloads folder". Recognised locally and sent straight to the `open` tool: instant, and immune to a
 * small model describing the action instead of taking it. Anything else (or a failed open) goes to the model.
 */

export interface QuickOpen {
  target: string;
  /** what to call it in the notch: "Calendar", "github.com", "Downloads" */
  label: string;
}

const FOLDERS: Record<string, string> = {
  downloads: "~/Downloads",
  documents: "~/Documents",
  desktop: "~/Desktop",
  pictures: "~/Pictures",
  movies: "~/Movies",
  music: "~/Music",
  home: "~",
  applications: "/Applications",
};

const titleCase = (s: string) => s.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
const URLISH = /^(https?:\/\/\S+|mailto:\S+|[\w-]+(\.[\w-]+)+(\/\S*)?)$/i;

export function quickOpen(prompt: string): QuickOpen | null {
  const m = prompt
    .trim()
    .replace(/[.!?]+$/, "")
    .match(/^(?:please\s+)?(?:open|launch|start|run|show)\s+(?:up\s+)?(?:the\s+|my\s+)?(.+?)$/i);
  if (!m) return null;
  let what = m[1].trim();
  // Anything compound is the model's job: "open X and do Y", lists, questions, file searches.
  if (/[,;]|\b(and|then|with|which|that|where|find|search|latest|last|recent|file|files|tab|tabs)\b|\?/i.test(what)) return null;

  const folder = what.toLowerCase().replace(/\s+folder$/, "");
  if (FOLDERS[folder] && (/\bfolder$/i.test(what) || folder in FOLDERS)) {
    return { target: FOLDERS[folder], label: titleCase(folder) };
  }
  if (URLISH.test(what)) {
    const target = /^(https?:|mailto:)/i.test(what) ? what : `https://${what}`;
    return { target, label: what.replace(/^https?:\/\//i, "") };
  }
  what = what.replace(/\s+(app|application)$/i, "").trim();
  if (!what || what.split(/\s+/).length > 4 || !/^[\p{L}\p{N} .&'+-]+$/u.test(what)) return null;
  const name = titleCase(what);
  return { target: name, label: name };
}

/**
 * macOS actions with one well-known command. They go through `bash`, so they still ask first in "ask" mode, and a
 * missing permission fails the step and hands it to the model, which asks the user for that permission.
 */
export interface QuickCommand {
  command: string;
  done: string;
}

const SYSTEM: { match: RegExp; cmd: QuickCommand }[] = [
  {
    match: /^(?:please\s+)?(?:empty|clear|clean)\s+(?:out\s+)?(?:the\s+|my\s+)?(?:trash|bin|recycle\s+bin)(?:\s+(?:bin|can))?$/i,
    cmd: { command: `osascript -e 'tell application "Finder" to empty trash'`, done: "Emptied the Trash" },
  },
];

export function quickCommand(prompt: string): QuickCommand | null {
  const p = prompt.trim().replace(/[.!?]+$/, "");
  return SYSTEM.find((s) => s.match.test(p))?.cmd ?? null;
}

/** Wraps the real provider: answers quick commands itself, hands everything else (and failures) through. */
export class QuickActionProvider implements LlmProvider {
  readonly runtime: LlmProvider["runtime"];
  readonly name: string;

  constructor(private readonly inner: LlmProvider) {
    this.runtime = inner.runtime;
    this.name = inner.name;
  }

  next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep> {
    const plain = !input.selectedText && input.attachments.length === 0;
    const cmd = plain ? quickCommand(input.prompt) : null;
    if (cmd) {
      const [first] = input.history;
      if (!first) return Promise.resolve({ type: "tool", tool: "bash", args: { command: cmd.command } });
      if (input.history.length === 1 && first.tool === "bash" && first.ok && (first.result ?? "").startsWith("exit code 0")) {
        return Promise.resolve({ type: "final", headline: cmd.done, story: "Done directly; no model needed.", result: cmd.done });
      }
      // Failed (e.g. Automation not allowed) or the user skipped it: the model explains or asks for the permission.
      return this.inner.next(input, signal);
    }
    const q = plain ? quickOpen(input.prompt) : null;
    if (q) {
      const [first] = input.history;
      if (!first) return Promise.resolve({ type: "tool", tool: "open", args: { target: q.target } });
      if (input.history.length === 1 && first.tool === "open" && first.ok) {
        return Promise.resolve({ type: "final", headline: `Opened ${q.label}`, story: "Opened directly; no model needed.", result: first.result ?? "" });
      }
      // The open failed (no such app, not allowed…): let the model take it from here, error included.
    }
    return this.inner.next(input, signal);
  }
}
