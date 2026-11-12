import { describe, expect, it } from "vitest";
import { QuickActionProvider, quickCommand, quickOpen } from "./quickActions";
import type { LlmProvider, ProviderInput } from "./types";

describe("quick open", () => {
  it("recognises simple open commands", () => {
    expect(quickOpen("open calendar")).toEqual({ target: "Calendar", label: "Calendar" });
    expect(quickOpen("Launch the Safari app.")).toEqual({ target: "Safari", label: "Safari" });
    expect(quickOpen("please open system settings")).toEqual({ target: "System Settings", label: "System Settings" });
    expect(quickOpen("open github.com")).toEqual({ target: "https://github.com", label: "github.com" });
    expect(quickOpen("open https://ollama.com/library")).toMatchObject({ target: "https://ollama.com/library" });
    expect(quickOpen("open my downloads folder")).toEqual({ target: "~/Downloads", label: "Downloads" });
  });
  it("leaves anything compound to the model", () => {
    for (const p of [
      "open calendar and add a meeting",
      "open the latest pdf in downloads",
      "open notes, then write hello",
      "what does open source mean?",
      "how big is my downloads folder",
      "open the file report.txt",
    ])
      expect(quickOpen(p), p).toBeNull();
  });
});

describe("quick commands", () => {
  it("empties the trash through Finder", () => {
    for (const p of ["clear trash", "empty the trash", "Empty my bin.", "clean out the trash", "clear the trash bin"])
      expect(quickCommand(p)?.command, p).toBe(`osascript -e 'tell application "Finder" to empty trash'`);
    expect(quickCommand("what's in the trash?")).toBeNull();
    expect(quickCommand("clear trash older than a week")).toBeNull();
  });
});

describe("QuickActionProvider", () => {
  const inner: LlmProvider = { runtime: "local", name: "inner", next: async () => ({ type: "final", headline: "from model", story: "", result: "" }) };
  const input = (prompt: string, history: ProviderInput["history"] = []): ProviderInput => ({ prompt, selectedText: null, attachments: [], history });
  const s = new AbortController().signal;

  it("opens directly, then reports it", async () => {
    const p = new QuickActionProvider(inner);
    expect(await p.next(input("open calendar"), s)).toEqual({ type: "tool", tool: "open", args: { target: "Calendar" } });
    const done = await p.next(input("open calendar", [{ tool: "open", args: { target: "Calendar" }, needsConfirmation: false, ok: true, result: "Opened /System/Applications/Calendar.app" }]), s);
    expect(done).toMatchObject({ type: "final", headline: "Opened Calendar" });
  });
  it("runs the trash command, and hands a permission failure to the model", async () => {
    const p = new QuickActionProvider(inner);
    expect(await p.next(input("clear trash"), s)).toMatchObject({ type: "tool", tool: "bash" });
    const call = (ok: boolean, result: string) => [{ tool: "bash" as const, args: {}, needsConfirmation: true, ok, result }];
    expect(await p.next(input("clear trash", call(true, "exit code 0")), s)).toMatchObject({ type: "final", headline: "Emptied the Trash" });
    const denied = call(true, "exit code 1\nstderr:\nNot authorized to send Apple events to Finder. (-1743)");
    expect(await p.next(input("clear trash", denied), s)).toMatchObject({ headline: "from model" });
  });

  it("hands a failed open, and everything else, to the model", async () => {
    const p = new QuickActionProvider(inner);
    const failed = await p.next(input("open calender", [{ tool: "open", args: { target: "Calender" }, needsConfirmation: false, ok: false, result: "no app named Calender" }]), s);
    expect(failed).toMatchObject({ headline: "from model" });
    expect(await p.next(input("summarise my notes"), s)).toMatchObject({ headline: "from model" });
  });
});
