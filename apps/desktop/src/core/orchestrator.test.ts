import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_TOOL_CALLS, Task as TaskSchema, statusColour, type Task, type TaskStatus, type ToolName } from "@glint/shared";
import { InputError, Orchestrator, TOO_COMPLEX_HEADLINE, validateSubmit } from "./orchestrator";
import { MockByokProvider, MockLocalProvider, NoPlanError, pickProvider } from "./providers";
import type { LlmProvider, ToolExecutor } from "./types";

type Call = { tool: ToolName; args: Record<string, unknown>; confirmed: boolean };

function fakeTools(overrides: Partial<Record<ToolName, (args: Record<string, unknown>) => unknown>> = {}) {
  const calls: Call[] = [];
  const tools: ToolExecutor = {
    async run(tool, args, { confirmed }) {
      calls.push({ tool, args, confirmed });
      const o = overrides[tool];
      if (o) return o(args) as { ok: boolean; result: string };
      if (tool === "find_file") return { ok: true, result: JSON.stringify([{ path: `/Users/me/Documents/${args.query}`, name: String(args.query) }]) };
      if (tool === "rename_move") return { ok: true, result: `/Users/me/Documents/${args.to}` };
      return { ok: true, result: `${tool} ok` };
    },
  };
  return { tools, calls };
}

/** The timeout tests below are written against a 15 s budget; the app default is longer. */
const TEST_TIMEOUT_MS = 15_000;

function setup(opts: { provider?: LlmProvider; tools?: ToolExecutor } = {}) {
  const ft = fakeTools();
  const provider = opts.provider ?? new MockLocalProvider();
  const statuses = new Map<string, TaskStatus[]>();
  let n = 0;
  const orch = new Orchestrator({
    resolveProvider: async () => provider,
    tools: opts.tools ?? ft.tools,
    newId: () => `t${++n}`,
    timeoutMs: TEST_TIMEOUT_MS,
  });
  orch.subscribe((t) => {
    const arr = statuses.get(t.id) ?? [];
    if (arr[arr.length - 1] !== t.status) arr.push(t.status);
    statuses.set(t.id, arr);
  });
  return { orch, calls: ft.calls, statuses };
}

/** Resolve when the task reaches one of the given statuses. */
function until(orch: Orchestrator, id: string, ...want: TaskStatus[]): Promise<Task> {
  return new Promise((resolve) => {
    const cur = orch.get(id);
    if (cur && want.includes(cur.status)) return resolve(cur);
    const off = orch.subscribe((t) => {
      if (t.id === id && want.includes(t.status)) {
        off();
        resolve(t);
      }
    });
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Orchestrator: happy paths", () => {
  it("runs a find task queued → running → done and records the tool call", async () => {
    const { orch, calls, statuses } = setup();
    const t = orch.submit({ prompt: "find invoice.pdf" });
    expect(t.status).toBe("queued");
    const done = await until(orch, t.id, "done", "failed", "too_complex");
    expect(done.status).toBe("done");
    expect(statuses.get(t.id)).toEqual(["queued", "running", "done"]);
    expect(calls.map((c) => c.tool)).toEqual(["find_file"]);
    expect(done.toolCalls).toHaveLength(1);
    expect(done.toolCalls[0]).toMatchObject({ tool: "find_file", ok: true, needsConfirmation: false });
    expect(done.runtime).toBe("local");
    expect(done.headline).toMatch(/Found/);
    expect(done.finishedAt).not.toBeNull();
    expect(statusColour(done.status)).toBe("green");
    expect(() => TaskSchema.parse(done)).not.toThrow();
  });

  it("answers plain questions without tools", async () => {
    const { orch, calls } = setup();
    const t = orch.submit({ prompt: "what is a haiku?", selectedText: "some text" });
    const done = await until(orch, t.id, "done");
    expect(calls).toHaveLength(0);
    expect(done.story).toContain("some text");
  });

  it("point_at shows, doesn't act", async () => {
    const { orch, calls } = setup();
    const t = orch.submit({ prompt: "where do I click to export?" });
    const done = await until(orch, t.id, "done");
    expect(calls.map((c) => c.tool)).toEqual(["point_at"]);
    expect(done.headline).toMatch(/pointing/i);
  });

  it("feeds tool failures back to the provider", async () => {
    const ft = fakeTools({ open: () => ({ ok: false, result: "only http, https and mailto links can be opened" }) });
    const { orch } = setup({ tools: ft.tools });
    const t = orch.submit({ prompt: "open example.com" });
    const done = await until(orch, t.id, "done");
    expect(done.toolCalls[0].ok).toBe(false);
    expect(done.headline).toMatch(/Couldn't open/);
  });

  it("turns a throwing tool into ok:false rather than crashing", async () => {
    const ft = fakeTools({
      find_file: () => {
        throw new Error("boom");
      },
    });
    const { orch } = setup({ tools: ft.tools });
    const t = orch.submit({ prompt: "find x" });
    const done = await until(orch, t.id, "done");
    expect(done.toolCalls[0]).toMatchObject({ ok: false, result: "boom" });
  });
});

describe("Orchestrator: chats", () => {
  it("uses the caller's task id and chat, and passes the earlier turns to the provider", async () => {
    const seen: unknown[] = [];
    const provider: LlmProvider = {
      runtime: "local",
      name: "spy",
      next: async (input) => (seen.push(input.prior), { type: "final", headline: "ok", story: "", result: "ok" }),
    };
    const { orch } = setup({ provider });
    const prior = Array.from({ length: 8 }, (_, i) => ({ prompt: `q${i}`, answer: "a".repeat(i === 7 ? 5000 : 1) }));
    const t = orch.submit({ prompt: "and then?", id: "turn_1", chatId: "c1", prior });
    expect(t).toMatchObject({ id: "turn_1", chatId: "c1" });
    await until(orch, "turn_1", "done");
    const got = seen[0] as { prompt: string; answer: string }[];
    expect(got.map((p) => p.prompt)).toEqual(["q2", "q3", "q4", "q5", "q6", "q7"]);
    expect(got[5].answer.length).toBeLessThan(3_100);
  });
});

describe("Orchestrator: guardrails", () => {
  it(`stops after ${MAX_TOOL_CALLS} tool calls with too_complex`, async () => {
    const { orch, calls } = setup();
    const t = orch.submit({ prompt: "organise my downloads" });
    const done = await until(orch, t.id, "done", "failed", "too_complex");
    expect(done.status).toBe("too_complex");
    expect(done.headline).toBe(TOO_COMPLEX_HEADLINE);
    expect(calls).toHaveLength(MAX_TOOL_CALLS);
    expect(done.toolCalls).toHaveLength(MAX_TOOL_CALLS);
    expect(statusColour(done.status)).toBe("red");
    expect(() => TaskSchema.parse(done)).not.toThrow();
  });

  it("times out after 15 s of running time and ignores the late result", async () => {
    vi.useFakeTimers();
    const { orch, calls } = setup({ provider: new MockLocalProvider({ slowMs: 20_000 }) });
    const t = orch.submit({ prompt: "slow find report" });
    await vi.advanceTimersByTimeAsync(14_999);
    expect(orch.get(t.id)!.status).toBe("running");
    await vi.advanceTimersByTimeAsync(2);
    expect(orch.get(t.id)!.status).toBe("too_complex");
    expect(orch.get(t.id)!.headline).toBe(TOO_COMPLEX_HEADLINE);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(orch.get(t.id)!.status).toBe("too_complex");
    expect(calls).toHaveLength(0);
  });

  it("times out a hanging tool too", async () => {
    vi.useFakeTimers();
    const tools: ToolExecutor = { run: () => new Promise(() => {}) };
    const { orch } = setup({ tools });
    const t = orch.submit({ prompt: "find x" });
    await vi.advanceTimersByTimeAsync(15_001);
    expect(orch.get(t.id)!.status).toBe("too_complex");
  });

  it("rejects bad pill input", () => {
    expect(() => validateSubmit({ prompt: "  " })).toThrow(InputError);
    const att = (bytes: number) => ({ name: "a.png", bytes });
    expect(() => validateSubmit({ prompt: "x", attachments: [att(1), att(1), att(1)] })).toThrow(/At most 2/);
    expect(() => validateSubmit({ prompt: "x", attachments: [att(5 * 1024 * 1024 + 1)] })).toThrow(/5 MB/);
    expect(() => validateSubmit({ prompt: "x", attachments: [att(5 * 1024 * 1024)] })).not.toThrow();
  });
});

describe("Orchestrator: confirmation", () => {
  it("parks file changes in needs_input and resumes on confirm", async () => {
    const { orch, calls, statuses } = setup();
    const t = orch.submit({ prompt: "rename notes.txt to notes-old.txt" });
    const waiting = await until(orch, t.id, "needs_input");
    expect(statusColour(waiting.status)).toBe("yellow");
    expect(waiting.headline).toMatch(/Confirm: rename notes.txt → notes-old.txt/);
    expect(calls.map((c) => c.tool)).toEqual(["find_file"]); // rename NOT executed yet
    expect(orch.pendingCall(t.id)).toMatchObject({ tool: "rename_move" });
    expect(waiting.toolCalls[1]).toMatchObject({ tool: "rename_move", needsConfirmation: true, ok: null });

    expect(orch.respond(t.id, true)).toBe(true);
    const done = await until(orch, t.id, "done");
    expect(calls.map((c) => [c.tool, c.confirmed])).toEqual([
      ["find_file", false],
      ["rename_move", true],
    ]);
    expect(done.headline).toBe("Renamed to notes-old.txt");
    expect(statuses.get(t.id)).toEqual(["queued", "running", "needs_input", "running", "done"]);
  });

  it("cancel finishes without touching files", async () => {
    const { orch, calls } = setup();
    const t = orch.submit({ prompt: "rename notes.txt to x.txt" });
    await until(orch, t.id, "needs_input");
    orch.respond(t.id, false);
    const done = await until(orch, t.id, "done");
    expect(calls.map((c) => c.tool)).toEqual(["find_file"]);
    expect(done.headline).toMatch(/Cancelled/);
    expect(done.toolCalls[1]).toMatchObject({ ok: false });
    expect(orch.respond(t.id, true)).toBe(false);
  });

  it("pauses the timeout while waiting for the user", async () => {
    vi.useFakeTimers();
    const { orch } = setup();
    const t = orch.submit({ prompt: "rename notes.txt to y.txt" });
    await vi.advanceTimersByTimeAsync(10);
    expect(orch.get(t.id)!.status).toBe("needs_input");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(orch.get(t.id)!.status).toBe("needs_input");
    orch.respond(t.id, true);
    await vi.advanceTimersByTimeAsync(10);
    expect(orch.get(t.id)!.status).toBe("done");
  });

  it("a task waiting for input does not block the queue", async () => {
    const { orch } = setup();
    const a = orch.submit({ prompt: "rename notes.txt to z.txt" });
    const b = orch.submit({ prompt: "find budget" });
    expect(orch.get(b.id)!.status).toBe("queued");
    await until(orch, a.id, "needs_input");
    const bDone = await until(orch, b.id, "done");
    expect(bDone.status).toBe("done");
    expect(orch.get(a.id)!.status).toBe("needs_input");
    orch.respond(a.id, true);
    await until(orch, a.id, "done");
  });

  it("runs tasks one at a time in order", async () => {
    vi.useFakeTimers();
    const { orch } = setup({ provider: new MockLocalProvider({ latencyMs: 100 }) });
    const a = orch.submit({ prompt: "find a" });
    const b = orch.submit({ prompt: "find b" });
    await vi.advanceTimersByTimeAsync(1);
    expect(orch.get(a.id)!.status).toBe("running");
    expect(orch.get(b.id)!.status).toBe("queued");
    await vi.advanceTimersByTimeAsync(500);
    expect(orch.get(a.id)!.status).toBe("done");
    expect(orch.get(b.id)!.status).toBe("done");
    expect(orch.list().map((t) => t.id)).toEqual([b.id, a.id]); // newest first
  });
});

describe("Routing and providers", () => {
  it("picks the provider from the plan", () => {
    const local = new MockLocalProvider();
    const byok = new MockByokProvider("anthropic", async () => "sk-ant-xxx");
    expect(pickProvider("on_device", { local, byok })).toBe(local);
    expect(pickProvider("byok", { local, byok })).toBe(byok);
    expect(() => pickProvider("none", { local, byok })).toThrow(NoPlanError);
  });

  it("BYOK tasks are tagged byok", async () => {
    const { orch } = setup({ provider: new MockByokProvider("openai", async () => "sk-test-key-123456789012") });
    const t = orch.submit({ prompt: "find a" });
    const done = await until(orch, t.id, "done");
    expect(done.runtime).toBe("byok");
  });

  it("BYOK without a key fails clearly", async () => {
    const { orch } = setup({ provider: new MockByokProvider("kimi", async () => null) });
    const t = orch.submit({ prompt: "find a" });
    const done = await until(orch, t.id, "failed");
    expect(done.headline).toMatch(/No kimi API key/);
    expect(statusColour(done.status)).toBe("red");
  });

  it("fails the task when no provider can be resolved", async () => {
    const orch = new Orchestrator({
      resolveProvider: async () => {
        throw new NoPlanError();
      },
      tools: fakeTools().tools,
    });
    const t = orch.submit({ prompt: "find a" });
    const done = await until(orch, t.id, "failed");
    expect(done.headline).toMatch(/Choose a plan/);
  });

  it("hydrate marks unfinished history as interrupted", () => {
    const { orch } = setup();
    const base: Task = {
      id: "old",
      prompt: "x",
      selectedText: null,
      attachments: [],
      status: "running",
      runtime: "local",
      headline: "Working",
      story: null,
      result: null,
      toolCalls: [],
      createdAt: 1,
      finishedAt: null,
    };
    orch.hydrate([base, { ...base, id: "old2", status: "done" }]);
    expect(orch.get("old")!.status).toBe("failed");
    expect(orch.get("old2")!.status).toBe("done");
    orch.clearFinished();
    expect(orch.list()).toHaveLength(0);
  });
});
