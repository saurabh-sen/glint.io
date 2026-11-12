import { FILE_CHANGING_TOOLS, type ToolName } from "@glint/shared";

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

const CHANGES = new Set<ToolName>(FILE_CHANGING_TOOLS);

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

export function needsConfirmation(tool: ToolName, args: Record<string, unknown>): boolean {
  if (ALWAYS_ASK.has(tool)) return true;
  if (CHANGES.has(tool)) return true;
  if (tool === "bash") return !isReadOnlyCommand(String(args.command ?? ""));
  return false;
}

const base = (p: unknown) => String(p ?? "").split("/").filter(Boolean).pop() ?? String(p ?? "");
const short = (s: string, n = 52) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One-line notch headline for a pending confirmation. */
export function describeConfirmation(tool: ToolName, args: Record<string, unknown>): string {
  switch (tool) {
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
