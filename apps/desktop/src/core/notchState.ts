import type { Task } from "@glint/shared";

/** What the collapsed notch shows: its glow colour and the small line under it. */
export type NotchMood = "idle" | "working" | "attention" | "success" | "failure";

export interface NotchSummary {
  mood: NotchMood;
  /** queued, running or waiting for the user */
  pending: number;
  /** waiting for the user (a confirmation or a permission) */
  needsYou: number;
  /** finished since the user last opened the notch */
  done: number;
  failed: number;
  /** Whether the line under the notch is shown. */
  showLabel: boolean;
}

const ACTIVE = new Set<Task["status"]>(["queued", "running", "needs_input"]);
const FAILED = new Set<Task["status"]>(["failed", "too_complex"]);

/**
 * - idle: nothing pending, nothing new → soft brand glow, no label
 * - attention: a task is waiting for the user → amber glow, a nudge, "1 task needs you" (wins over working)
 * - working: tasks queued or running → cyan glow with a sweep, "n tasks running"
 * - success: new results, at least one done → green glow and a line under the notch ("● 2 done", "● 3 done ● 1 failed")
 * - failure: new results, all failed → red glow, "● n failed"
 * Results stop being "new" once the user opens the notch (`seen`).
 */
export function summarize(tasks: Task[], seen: ReadonlySet<string>): NotchSummary {
  const pending = tasks.filter((t) => ACTIVE.has(t.status)).length;
  const needsYou = tasks.filter((t) => t.status === "needs_input").length;
  const fresh = tasks.filter((t) => !ACTIVE.has(t.status) && !seen.has(t.id));
  const failed = fresh.filter((t) => FAILED.has(t.status)).length;
  const done = fresh.length - failed;
  const base = { pending, needsYou, done, failed };
  if (needsYou > 0) return { mood: "attention", ...base, showLabel: true };
  if (pending > 0) return { mood: "working", ...base, showLabel: true };
  if (done > 0) return { mood: "success", ...base, showLabel: true };
  if (failed > 0) return { mood: "failure", ...base, showLabel: true };
  return { mood: "idle", ...base, showLabel: false };
}

export const pendingLabel = (n: number) => `${n} task${n === 1 ? "" : "s"} running`;

/* ---------------- layout (points) ---------------- */

/** Open panel: a wide rectangle; height follows the content between these limits (then it scrolls). */
export const PANEL = { w: 720, minH: 220, maxH: 360, r: 24 };
/** Collapsed extras: the ears beside the notch while work is pending, the peek after a task finishes. */
export const EAR_W = 44;
export const PEEK_W = 360;
/** The peek's headline sits on its own line BELOW the notch: anything level with the notch is hidden by it. */
export const PEEK_LINE_H = 30;
export const LABEL_H = 20;
export const NOTCH_RADIUS = 10;

export interface Size {
  w: number;
  h: number;
  r: number;
}

export interface Notch {
  notchWidth: number;
  notchHeight: number;
}

/** Height of the open panel for content of `contentH` below the notch. */
export const openHeight = (notch: Notch, contentH: number) => Math.round(Math.min(PANEL.maxH, Math.max(PANEL.minH, notch.notchHeight + contentH)));

/** Size of the closed island: the notch, plus ears while pending, plus the label line, or the wider peek. */
export function collapsedSize(notch: Notch, summary: NotchSummary, peeking: boolean): Size {
  if (peeking) return { w: PEEK_W, h: notch.notchHeight + PEEK_LINE_H, r: 16 };
  const w = summary.mood === "working" || summary.mood === "attention" ? notch.notchWidth + EAR_W * 2 : notch.notchWidth;
  return summary.showLabel ? { w, h: notch.notchHeight + LABEL_H, r: 12 } : { w, h: notch.notchHeight, r: NOTCH_RADIUS };
}

/** Line under the notch while pending: waiting on the user is said first. */
export function pendingText(pending: number, needsYou: number): string {
  if (needsYou > 0) return needsYou === 1 ? "1 task needs you" : `${needsYou} tasks need you`;
  return pendingLabel(pending);
}
