import type { Task, ToolName } from "@glint/shared";
import { withoutUi } from "./genui";
import { describeConfirmation } from "./permissions";

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The interesting argument of a tool call, for one-line display. */
export function argSummary(tool: ToolName, args: Record<string, unknown>, n = 90): string {
  const key: Partial<Record<ToolName, string>> = {
    bash: "command", read_file: "path", write_file: "path", edit_file: "path", list_dir: "path",
    glob: "pattern", grep: "pattern", find_file: "query", open: "target", rename_move: "from",
    ui_tree: "app", ui_click: "id", ui_type: "text", key_press: "keys",
  };
  const k = key[tool];
  const v = k && args[k] !== undefined ? String(args[k]) : Object.values(args).map(String).join(" → ");
  return short(v, n);
}

/** What a task is doing right now, e.g. `du -sh ~/Downloads` or `read_file README.md`. */
export function liveStep(t: Task): string {
  if (t.status === "queued") return "Waiting for the task before it";
  if (t.status === "needs_input") {
    const c = t.toolCalls[t.toolCalls.length - 1];
    return c ? describeConfirmation(c.tool, c.args, t.toolCalls).replace(/^Confirm: /, "") : "Waiting for you";
  }
  const last = t.toolCalls[t.toolCalls.length - 1];
  if (last && last.ok === null) return last.tool === "bash" ? argSummary("bash", last.args) : `${last.tool} ${argSummary(last.tool, last.args)}`;
  return t.toolCalls.length ? `Thinking · step ${t.toolCalls.length + 1}` : "Thinking";
}

/** The answer in one line: the first line of the result, else the story. */
export function answerLine(t: Task): string {
  const first = withoutUi(t.result ?? "").split("\n").map((l) => l.trim()).find(Boolean);
  return short(first ?? t.story ?? "", 120);
}

/** 0:07, 1:32, 12:05 */
export function elapsed(fromMs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor((nowMs - fromMs) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

const UNITS: [string, number][] = [["w", 604_800], ["d", 86_400], ["h", 3600], ["m", 60], ["s", 1]];

/** How long something took, every non-zero unit joined by dots: 3s, 4m, 1h.5m, 1d.23h.59m, 1w.6d.20h.59m.10s. */
export function duration(ms: number): string {
  let s = Math.max(0, Math.round(ms / 1000));
  const parts: string[] = [];
  for (const [u, n] of UNITS) {
    if (s >= n) parts.push(`${Math.floor(s / n)}${u}`);
    s %= n;
  }
  return parts.join(".") || "0s";
}

/** "took 4m" for a finished task or turn, else null. */
export const tookText = (createdAt: number, finishedAt: number | null) => (finishedAt ? `took ${duration(finishedAt - createdAt)}` : null);

export function timeAgo(ms: number, nowMs: number): string {
  const s = Math.round((nowMs - ms) / 1000);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`;
}
