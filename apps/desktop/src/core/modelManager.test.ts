import { afterEach, describe, expect, it, vi } from "vitest";
import { FALLBACK_MODELS, chooseTier, formatBytes, simulateDownload } from "./modelManager";
import { looksLikeKey, maskKey, MemorySecretStore } from "./secretStore";
import { scriptedStep } from "./providers";

afterEach(() => vi.useRealTimers());

describe("chooseTier", () => {
  it("Intel → BYOK", () => {
    expect(chooseTier({ ramGb: 32, appleSilicon: false }).kind).toBe("byok_recommended");
  });
  it("8 GB → ~4B, 16 GB+ → ~8B, <8 GB → BYOK", () => {
    const t8 = chooseTier({ ramGb: 8, appleSilicon: true });
    expect(t8.kind === "model" && t8.model.id).toBe("qwen-4b");
    const t16 = chooseTier({ ramGb: 16, appleSilicon: true });
    expect(t16.kind === "model" && t16.model.id).toBe("qwen-8b");
    const t64 = chooseTier({ ramGb: 64, appleSilicon: true });
    expect(t64.kind === "model" && t64.model.id).toBe("qwen-8b");
    expect(chooseTier({ ramGb: 4, appleSilicon: true }).kind).toBe("byok_recommended");
  });
  it("uses the manifest when given", () => {
    const models = [...FALLBACK_MODELS, { id: "big", name: "Big", minRamGb: 32, sizeBytes: 9e9, url: "", sha256: "" }];
    const t = chooseTier({ ramGb: 36, appleSilicon: true }, models);
    expect(t.kind === "model" && t.model.id).toBe("big");
  });
});

describe("simulateDownload", () => {
  it("reports monotonic progress to 100%", async () => {
    vi.useFakeTimers();
    const seen: number[] = [];
    const p = simulateDownload(FALLBACK_MODELS[0], (x) => seen.push(x.fraction), { durationMs: 1000, tickMs: 100 });
    await vi.advanceTimersByTimeAsync(1000);
    await p;
    expect(seen).toHaveLength(10);
    expect(seen[seen.length - 1]).toBe(1);
    expect([...seen].sort((a, b) => a - b)).toEqual(seen);
  });
  it("can be cancelled", async () => {
    vi.useFakeTimers();
    const ctrl = new AbortController();
    const p = simulateDownload(FALLBACK_MODELS[0], () => {}, { durationMs: 1000, tickMs: 100, signal: ctrl.signal });
    const assertion = expect(p).rejects.toThrow(/cancelled/);
    ctrl.abort();
    await vi.advanceTimersByTimeAsync(100);
    await assertion;
  });
  it("formats bytes", () => {
    expect(formatBytes(2_600_000_000)).toBe("2.6 GB");
  });
});

describe("secrets", () => {
  it("memory store + masking + key shape", async () => {
    const s = new MemorySecretStore();
    await s.set("byok.anthropic", "sk-ant-abcdefghijklmnopqrstuvwxyz");
    expect(await s.get("byok.anthropic")).toContain("sk-ant-");
    await s.delete("byok.anthropic");
    expect(await s.get("byok.anthropic")).toBeNull();
    expect(maskKey("sk-ant-abcdefghijklmnop1234")).toBe("••••1234");
    expect(looksLikeKey("anthropic", "sk-ant-abcdefghijklmnopqrstuvwxyz")).toBe(true);
    expect(looksLikeKey("anthropic", "sk-abcdefghijklmnopqrstuvwxyz")).toBe(false);
    expect(looksLikeKey("openai", "short")).toBe(false);
  });
});

describe("scripted provider", () => {
  const base = { selectedText: null, attachments: [], history: [] };
  it("plans canned tool calls", () => {
    expect(scriptedStep({ ...base, prompt: "find file report.pdf" })).toMatchObject({ type: "tool", tool: "find_file", args: { query: "report.pdf" } });
    expect(scriptedStep({ ...base, prompt: "open github.com" })).toMatchObject({ tool: "open", args: { target: "https://github.com" } });
    expect(scriptedStep({ ...base, prompt: "open Notes" })).toMatchObject({ tool: "open", args: { target: "Notes" } });
    expect(scriptedStep({ ...base, prompt: "open budget.xlsx" })).toMatchObject({ tool: "find_file" });
    expect(scriptedStep({ ...base, prompt: "rename a.txt to b.txt" })).toMatchObject({ tool: "find_file", args: { query: "a.txt" } });
    expect(scriptedStep({ ...base, prompt: "where do I click to save" })).toMatchObject({ tool: "point_at" });
  });
});
