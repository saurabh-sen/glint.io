import { FILE_CHANGING_TOOLS, UI_ACTION_TOOLS, type ToolCall, type ToolName } from "@glint/shared";

/**
 * Which tool calls need the user's confirmation (the notch shows Confirm / Cancel).
 * Mirrors `is_read_only` in `src-tauri/src/shell.rs`, which enforces the same rule; keep them in step.
 */
const READ_ONLY = new Set([
  "ls", "pwd", "cat", "head", "tail", "wc", "file", "stat", "du", "df", "find", "grep", "egrep", "fgrep", "rg",
  "which", "whoami", "date", "echo", "uname", "sw_vers", "ps", "tree", "mdfind", "mdls", "uptime", "cal", "id",
  "hostname", "basename", "dirname", "realpath", "printenv",
]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "show", "branch", "remote"]);
const GIT_WRITES = new Set(["-d", "-D", "--delete", "add", "remove", "rm", "set-url", "--output"]);
const FIND_WRITES = new Set(["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint"]);

export function isReadOnlyCommand(command: string): boolean {
  const c = command.trim();
  if (!c || /[\n;&><`$()]/.test(c)) return false;
  return c.split("|").every((seg) => {
    const words = seg.trim().split(/\s+/).filter(Boolean);
    const first = words[0];
    if (!first) return false;
    if (first === "git") return READ_ONLY_GIT.has(words[1] ?? "") && !words.some((w) => GIT_WRITES.has(w));
    if (first === "find") return !words.some((w) => FIND_WRITES.has(w));
    return READ_ONLY.has(first);
  });
}

const CHANGES = new Set<ToolName>([...FILE_CHANGING_TOOLS, ...UI_ACTION_TOOLS]);

/** Steps that wait for the user even in automatic mode (they need the user to do something). */
export const ALWAYS_ASK: ReadonlySet<ToolName> = new Set<ToolName>(["ask_permission"]);

/** macOS privacy panes Glint may ask the user to open, with how the notch names them. */
export const PRIVACY_PANES = {
  full_disk_access: "Full Disk Access",
  automation: "Automation",
  accessibility: "Accessibility",
  screen_recording: "Screen Recording",
} as const;
export type PrivacyPane = keyof typeof PRIVACY_PANES;
export const paneLabel = (p: unknown) => PRIVACY_PANES[p as PrivacyPane] ?? "a macOS permission";

/** Words on a button that mean the click can't be taken back (sends, deletes, pays, posts, quits). */
const RISKY_LABEL = /\b(send|delete|remove|trash|empty|erase|discard|pay|buy|purchase|order|checkout|check out|post|publish|submit|transfer|share|reply|sign out|log ?out|quit|uninstall|unsubscribe)\b/i;

/** Keys that commit or destroy: Return sends in chats and forms; ⌘⌫ trashes; ⌘Q / ⌘W quit or close. */
function riskyKeys(keys: string): boolean {
  const parts = keys.toLowerCase().replace(/⌘/g, "cmd+").replace(/\s+/g, "").split("+").filter(Boolean);
  const key = parts[parts.length - 1] ?? "";
  const cmd = parts.some((p) => p === "cmd" || p === "command" || p === "meta");
  if (key === "return" || key === "enter") return true;
  return cmd && ["delete", "backspace", "forwarddelete", "forward_delete", "q", "w"].includes(key);
}

/**
 * Steps that ask even in automatic mode or after "Allow for this task": permission requests, and app actions that
 * send, delete, pay, post or quit (Skydive and Freefall pause for the same). An element missing from the latest
 * snapshot counts as risky, since Glint can't tell what it is.
 */
export function alwaysAsk(tool: ToolName, args: Record<string, unknown>, history: readonly ToolCall[] = []): boolean {
  if (ALWAYS_ASK.has(tool)) return true;
  switch (tool) {
    case "key_press":
      return riskyKeys(String(args.keys ?? ""));
    case "ui_type":
      return /[\r\n]/.test(String(args.text ?? ""));
    case "ui_click": {
      const label = elementLabel(args.id, history);
      return label.startsWith("element ") || RISKY_LABEL.test(label.replace(/ in [^"]*$/, ""));
    }
    default:
      return false;
  }
}

export function needsConfirmation(tool: ToolName, args: Record<string, unknown>): boolean {
  if (ALWAYS_ASK.has(tool)) return true;
  if (CHANGES.has(tool)) return true;
  if (tool === "bash") return !isReadOnlyCommand(String(args.command ?? ""));
  return false;
}

const base = (p: unknown) => String(p ?? "").split("/").filter(Boolean).pop() ?? String(p ?? "");
const short = (s: string, n = 52) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The element `id` as the latest `ui_tree` result in `history` lists it, e.g. `Button "Send"` (from
 * `[12] Button "Send" (840,612 80×28)`), plus the app. The notch shows what Glint will touch, not a bare number.
 */
export function elementLabel(id: unknown, history: readonly ToolCall[]): string {
  const tree = [...history].reverse().find((c) => c.tool === "ui_tree" && c.ok && c.result)?.result ?? "";
  const app = tree.match(/^App: (.+?)(?: · window|\n|$)/m)?.[1];
  const line = tree.split("\n").find((l) => l.startsWith(`[${String(id)}] `));
  const what = line ? line.replace(/^\[\d+\] /, "").replace(/ \(-?\d+,-?\d+ \d+×\d+\).*$/, "").replace(/ value="[^"]*"/, "") : `element ${String(id)}`;
  return app ? `${what} in ${app}` : what;
}

/** One-line notch headline for a pending confirmation. `history` (the task's calls so far) names UI elements. */
export function describeConfirmation(tool: ToolName, args: Record<string, unknown>, history: readonly ToolCall[] = []): string {
  switch (tool) {
    case "ui_click":
      return `Confirm: click ${short(elementLabel(args.id, history))}`;
    case "ui_type": {
      const text = String(args.text ?? "");
      const into = args.id !== undefined && args.id !== null ? ` into ${elementLabel(args.id, history)}` : "";
      return short(`Confirm: type "${text.replace(/\n/g, "⏎")}"${into}`, 90);
    }
    case "key_press":
      return `Confirm: press ${short(String(args.keys ?? ""))}`;
    case "rename_move":
      return `Confirm: rename ${base(args.from)} → ${base(args.to)}`;
    case "write_file":
      return `Confirm: write ${base(args.path)}`;
    case "edit_file":
      return `Confirm: edit ${base(args.path)}`;
    case "bash":
      return `Confirm: run ${short(String(args.command ?? ""))}`;
    case "ask_permission":
      return `Permission needed: ${paneLabel(args.pane)}`;
    default:
      return `Confirm ${tool}`;
  }
}
