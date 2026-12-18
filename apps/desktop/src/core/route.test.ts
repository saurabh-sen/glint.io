import { describe, expect, it } from "vitest";
import type { ToolCall } from "@glint/shared";
import * as route from "./route";
import { modelLabel, pickTier, shouldEscalate } from "./route";

const ask = (prompt: string, extra: Partial<Parameters<typeof pickTier>[0]> = {}) => pickTier({ prompt, selectedText: null, attachments: [], ...extra }).tier;
const call = (ok: boolean, tool: ToolCall["tool"] = "ui_click", args: Record<string, unknown> = { id: 1 }): ToolCall => ({ tool, args, result: ok ? "ok" : "no", ok, needsConfirmation: false });

describe("pickTier", () => {
  it("routes each request of a chat on its own: simple, writing, complex, then simple again", () => {
    // The user's own sequence. Every message is a new task, so the tier is picked again each time (both ways).
    expect(ask("open Gmail")).toBe(0);
    expect(ask("write a small mail to Priya saying I'll be late")).toBe(1);
    expect(ask("send the mail and then grab the summary of all the mails Gmail currently has, and based on the summary take out the analysis")).toBe(2);
    expect(
      ask("based on the analysis write a small Excel file with charts, then copy the chart and share the Excel file over mail to my leadership"),
    ).toBe(2);
    expect(ask("Open Brave and then YouTube")).toBe(0);
  });

  it("keeps chains of quick actions on the simple tier", () => {
    for (const p of ["open Safari", "what's 2+2", "click the Bold button", "press cmd+t", "open Spotify, play my liked songs", "go to youtube.com then search lo-fi"])
      expect(ask(p)).toBe(0);
  });

  it("sends writing to the standard tier", () => {
    for (const p of ["reply to Sam that the deck is ready", "make a new note, title it Groceries", "write something in the text input", "draft a message to the team"])
      expect(ask(p)).toBe(1);
  });

  it("sends analysis, files of data, code, long chains and attachments to the complex tier", () => {
    expect(ask("refactor the login module")).toBe(2);
    expect(ask("fix the failing tests in my repo")).toBe(2);
    expect(ask("organise my Downloads folder")).toBe(2);
    expect(ask("compare these two offers")).toBe(2);
    expect(ask("open Notes, write a list, copy it, then email it to Sam")).toBe(2); // 4 steps with writing
    expect(ask("summarise", { attachments: [{ name: "a.pdf", bytes: 10 }] })).toBe(2);
    expect(ask("x ".repeat(201))).toBe(2);
  });

  it("splits a request into actions", () => {
    const { splitActions } = route;
    expect(splitActions("Open Brave and then YouTube")).toEqual(["Open Brave", "YouTube"]);
    expect(splitActions("open Mail and write to Sam")).toEqual(["open Mail", "write to Sam"]);
    expect(splitActions("find salt and pepper")).toEqual(["find salt and pepper"]);
  });
});

describe("shouldEscalate", () => {
  it("moves up after two failures in a row, a repeated step, or too many steps", () => {
    expect(shouldEscalate([call(true), call(false), call(false, "ui_type", { text: "a" })], 0, 0)).toBe("2 failed steps in a row");
    expect(shouldEscalate([call(true), call(true)], 0, 0)).toBe("repeated the same step");
    expect(shouldEscalate(Array.from({ length: 8 }, (_, i) => call(true, "ui_click", { id: i })), 0, 0)).toBe("over 8 steps");
    expect(shouldEscalate([call(true, "ui_tree", {}), call(false)], 0, 0)).toBeNull();
  });
  it("only counts steps since the last move, and never moves past the top", () => {
    const h = [call(false), call(false)];
    expect(shouldEscalate(h, 1, 2)).toBeNull();
    expect(shouldEscalate(h, 2, 0)).toBeNull();
  });
});

it("labels Claude models", () => {
  expect(modelLabel("claude-haiku-5-5")).toBe("Haiku 5.5");
  expect(modelLabel("claude-opus-5")).toBe("Opus 5");
  expect(modelLabel("gpt-5")).toBe("gpt-5");
});
