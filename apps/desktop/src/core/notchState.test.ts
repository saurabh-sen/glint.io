import { describe, expect, it } from "vitest";
import type { Task } from "@glint/shared";
import { EAR_W, LABEL_H, PANEL, PEEK_LINE_H, PEEK_W, collapsedSize, openHeight, pendingLabel, pendingText, summarize } from "./notchState";

const task = (id: string, status: Task["status"]): Task => ({
  id, status, prompt: id, selectedText: null, attachments: [], runtime: "local", headline: id,
  story: null, result: null, toolCalls: [], createdAt: 0, finishedAt: status === "done" ? 1 : null,
});

describe("island layout", () => {
  const notch = { notchWidth: 179, notchHeight: 32 };
  const idle = summarize([], new Set());
  it("closed: the notch itself when idle, with ears and a label when pending, wider when peeking", () => {
    expect(collapsedSize(notch, idle, false)).toEqual({ w: 179, h: 32, r: 10 });
    const working = summarize([task("a", "running")], new Set());
    expect(collapsedSize(notch, summarize([task("a", "needs_input")], new Set()), false).w).toBe(179 + EAR_W * 2);
    expect(collapsedSize(notch, working, false)).toEqual({ w: 179 + EAR_W * 2, h: 32 + LABEL_H, r: 12 });
    // The peek's text needs its own line below the notch (the camera housing covers the notch's own strip).
    expect(collapsedSize(notch, idle, true)).toEqual({ w: PEEK_W, h: 32 + PEEK_LINE_H, r: 16 });
  });
  it("open: 720 wide, height follows content between 220 and 360", () => {
    expect(PANEL.w).toBe(720);
    expect(openHeight(notch, 40)).toBe(PANEL.minH);
    expect(openHeight(notch, 260)).toBe(292);
    expect(openHeight(notch, 2000)).toBe(PANEL.maxH);
  });
  it("says when tasks need the user", () => {
    expect(pendingText(3, 0)).toBe("3 tasks running");
    expect(pendingText(3, 1)).toBe("1 task needs you");
    expect(pendingText(3, 2)).toBe("2 tasks need you");
  });
});

describe("notch summary", () => {
  it("idle when nothing is pending or new", () => {
    expect(summarize([], new Set())).toMatchObject({ mood: "idle", showLabel: false });
    expect(summarize([task("a", "done")], new Set(["a"]))).toMatchObject({ mood: "idle" });
  });
  it("a task waiting for the user is its own state, ahead of working", () => {
    const s = summarize([task("a", "running"), task("b", "needs_input"), task("c", "queued"), task("d", "done")], new Set());
    expect(s).toMatchObject({ mood: "attention", pending: 3, needsYou: 1, showLabel: true });
  });
  it("working when tasks are only queued or running", () => {
    expect(summarize([task("a", "running"), task("c", "queued")], new Set())).toMatchObject({ mood: "working", pending: 2, needsYou: 0 });
    expect(pendingLabel(1)).toBe("1 task running");
    expect(pendingLabel(3)).toBe("3 tasks running");
  });
  it("green with a '● 2 done' label when everything new passed", () => {
    expect(summarize([task("a", "done"), task("b", "done")], new Set())).toMatchObject({ mood: "success", done: 2, failed: 0, showLabel: true });
  });
  it("green with a ● 3 ● 1 failed label when some failed", () => {
    const s = summarize([task("a", "done"), task("b", "done"), task("c", "done"), task("d", "failed")], new Set());
    expect(s).toMatchObject({ mood: "success", done: 3, failed: 1, showLabel: true });
  });
  it("red when every new result failed", () => {
    expect(summarize([task("a", "too_complex")], new Set())).toMatchObject({ mood: "failure", failed: 1, showLabel: true });
  });
});
