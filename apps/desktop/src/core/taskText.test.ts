import { describe, expect, it } from "vitest";
import type { Task } from "@glint/shared";
import { answerLine, duration, elapsed, liveStep, tookText } from "./taskText";

const base: Task = {
  id: "t", prompt: "p", selectedText: null, attachments: [], status: "running", runtime: "local", headline: "h",
  story: null, result: null, toolCalls: [], createdAt: 0, finishedAt: null,
};

describe("task text", () => {
  it("says how long a task took, every non-zero unit", () => {
    const s = 1000, m = 60 * s, h = 60 * m, d = 24 * h, w = 7 * d;
    expect(duration(3 * s)).toBe("3s");
    expect(duration(400)).toBe("0s");
    expect(duration(4 * m)).toBe("4m");
    expect(duration(h + 5 * m)).toBe("1h.5m");
    expect(duration(d + 23 * h + 59 * m)).toBe("1d.23h.59m");
    expect(duration(w + 6 * d + 20 * h + 59 * m + 10 * s)).toBe("1w.6d.20h.59m.10s");
    expect(tookText(0, 2_400)).toBe("took 2s");
    expect(tookText(0, null)).toBeNull();
  });

  it("live step shows the running command, or thinking between steps", () => {
    expect(liveStep(base)).toBe("Thinking");
    const running = { ...base, toolCalls: [{ tool: "bash" as const, args: { command: "du -sh ~/Downloads" }, needsConfirmation: false, ok: null, result: null }] };
    expect(liveStep(running)).toBe("du -sh ~/Downloads");
    const between = { ...base, toolCalls: [{ ...running.toolCalls[0], ok: true, result: "2.1G" }] };
    expect(liveStep(between)).toBe("Thinking · step 2");
    const waiting = { ...running, status: "needs_input" as const, toolCalls: [{ ...running.toolCalls[0], args: { command: "pnpm install" } }] };
    expect(liveStep(waiting)).toBe("run pnpm install");
  });
  it("answer line is the first line of the result", () => {
    expect(answerLine({ ...base, result: "\n2.1 GB in total\nmore" })).toBe("2.1 GB in total");
    expect(answerLine({ ...base, story: "Stopped" })).toBe("Stopped");
  });
  it("elapsed is m:ss", () => {
    expect(elapsed(0, 7_400)).toBe("0:07");
    expect(elapsed(0, 92_000)).toBe("1:32");
  });
});
