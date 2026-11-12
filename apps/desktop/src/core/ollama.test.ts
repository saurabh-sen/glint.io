import { describe, expect, it } from "vitest";
import { Task as TaskSchema, type Task, type TaskStatus, type ToolName } from "@glint/shared";
import type { FetchLike } from "./apiClient";
import {
  CloudDiversionProvider,
  OllamaError,
  OllamaProvider,
  TOOL_SPECS,
  buildMessages,
  listModels,
  parseTextToolCall,
  splitFinal,
  stripThinking,
} from "./ollama";
import { Orchestrator } from "./orchestrator";
import { describeConfirmation, isReadOnlyCommand, needsConfirmation } from "./permissions";
import type { ToolExecutor } from "./types";

type Reply = { content?: string; tool_calls?: { function: { name: string; arguments: unknown } }[] } | { status: number; error: string };

/** A scripted Ollama server: answers /api/chat with the next reply and records every request body. */
function stubOllama(replies: Reply[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch: FetchLike = async (url, init) => {
    if (url.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "qwen3:8b", size: 5e9, details: { parameter_size: "8.2B" } }] }));
    bodies.push(JSON.parse(String(init?.body)));
    const r = replies.shift();
    if (!r) throw new Error("no more scripted replies");
    if ("status" in r) return new Response(JSON.stringify({ error: r.error }), { status: r.status });
    return new Response(JSON.stringify({ message: { role: "assistant", content: r.content ?? "", tool_calls: r.tool_calls }, done: true }));
  };
  return { fetch, bodies };
}

const ctx = async () => ({ home: "/Users/me", folders: ["/Users/me/Projects"], now: new Date("2026-11-11T10:00:00Z") });
const provider = (fetch: FetchLike) => new OllamaProvider({ baseUrl: "http://localhost:11434/", model: "qwen3:8b" }, fetch, ctx);
const tool = (name: string, args: unknown) => ({ tool_calls: [{ function: { name, arguments: args } }] });
const input = (prompt: string) => ({ prompt, selectedText: null, attachments: [], history: [] });
const signal = new AbortController().signal;

function fakeTools() {
  const calls: { tool: ToolName; args: Record<string, unknown>; confirmed: boolean }[] = [];
  const tools: ToolExecutor = {
    async run(tool, args, { confirmed }) {
      calls.push({ tool, args, confirmed });
      if (tool === "list_dir") return { ok: true, result: "/Users/me/Projects/app\n  src/\n  README.md  (20 bytes)" };
      if (tool === "read_file") return { ok: true, result: "     1\t# App\n     2\tTODO: docs" };
      if (tool === "edit_file") return confirmed ? { ok: true, result: "Edited README.md (1 replacement)" } : { ok: false, result: "needs confirmation" };
      if (tool === "bash") return { ok: true, result: "exit code 0\nstdout:\n2" };
      return { ok: true, result: `${tool} ok` };
    },
  };
  return { tools, calls };
}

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

describe("Ollama provider", () => {
  it("sends model, tools, num_ctx and a system prompt with the allowed folders", async () => {
    const { fetch, bodies } = stubOllama([{ content: "Hello there\nI can help." }]);
    const step = await provider(fetch).next(input("hi"), signal);
    expect(step).toEqual({ type: "final", headline: "Hello there", story: "Answered directly, no tools needed.", result: "I can help." });
    const body = bodies[0];
    expect(body).toMatchObject({ model: "qwen3:8b", stream: false, think: false, options: { num_ctx: 16384 } });
    expect((body.tools as unknown[]).length).toBe(TOOL_SPECS.length);
    const sys = (body.messages as { role: string; content: string }[])[0];
    expect(sys.role).toBe("system");
    expect(sys.content).toContain("/Users/me/Projects");
  });

  it("maps native tool calls (arguments as an object or a JSON string)", async () => {
    const { fetch } = stubOllama([tool("list_dir", { path: "~/Projects" }), tool("bash", '{"command":"git status"}')]);
    const p = provider(fetch);
    expect(await p.next(input("x"), signal)).toEqual({ type: "tool", tool: "list_dir", args: { path: "~/Projects" } });
    expect(await p.next(input("x"), signal)).toEqual({ type: "tool", tool: "bash", args: { command: "git status" } });
  });

  it("accepts tool calls written as JSON text by small models", async () => {
    const { fetch } = stubOllama([{ content: '<tool_call>{"name":"glob","arguments":{"pattern":"*.md"}}</tool_call>' }]);
    expect(await provider(fetch).next(input("x"), signal)).toEqual({ type: "tool", tool: "glob", args: { pattern: "*.md" } });
    expect(parseTextToolCall('```json\n{"name":"read_file","parameters":{"path":"/a"}}\n```')).toEqual({ name: "read_file", args: { path: "/a" } });
    expect(parseTextToolCall("Just text {not json}")).toBeNull();
  });

  it("repairs an unknown tool name by telling the model, then gives up", async () => {
    const { fetch, bodies } = stubOllama([tool("delete_everything", {}), tool("list_dir", { path: "/x" })]);
    expect(await provider(fetch).next(input("x"), signal)).toMatchObject({ type: "tool", tool: "list_dir" });
    const repair = (bodies[1].messages as { role: string; content: string }[]).slice(-1)[0];
    expect(repair.role).toBe("tool");
    expect(repair.content).toMatch(/no tool named "delete_everything"/);

    const bad = stubOllama([tool("nope", {}), tool("nope", {}), tool("nope", {})]);
    await expect(provider(bad.fetch).next(input("x"), signal)).rejects.toThrow(/doesn't exist/);
  });

  it("turns escalate_to_cloud into an escalate step", async () => {
    const { fetch } = stubOllama([tool("escalate_to_cloud", { reason: "needs today's news" })]);
    expect(await provider(fetch).next(input("news?"), signal)).toEqual({ type: "escalate", reason: "needs today's news" });
  });

  it("strips <think> blocks and explains missing models and a stopped server", async () => {
    expect(stripThinking("<think>hmm</think>\nDone")).toBe("Done");
    const missing = stubOllama([{ status: 404, error: 'model "qwen3:8b" not found, try pulling it first' }]);
    await expect(provider(missing.fetch).next(input("x"), signal)).rejects.toThrow(/ollama pull qwen3:8b/);
    const down: FetchLike = () => Promise.reject(new TypeError("fetch failed"));
    await expect(provider(down).next(input("x"), signal)).rejects.toThrow(OllamaError);
    await expect(provider(down).next(input("x"), signal)).rejects.toThrow(/ollama serve/);
  });

  it("puts earlier chat turns between the system prompt and the new request", () => {
    const msgs = buildMessages({ ...input("and of the UK?"), prior: [{ prompt: "who is pm of india", answer: "Narendra Modi" }] }, { home: "/h", folders: [] });
    expect(msgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(msgs[1].content).toContain("who is pm of india");
    expect(msgs[2].content).toBe("Narendra Modi");
    expect(msgs[3].content).toContain("and of the UK?");
    // the system prompt doesn't depend on the chat (the model's prompt cache stays valid)
    expect(msgs[0].content).toBe(buildMessages(input("x"), { home: "/h", folders: [] })[0].content);
  });

  it("replays history as assistant tool_calls + tool results, errors marked", () => {
    const msgs = buildMessages(
      {
        ...input("fix it"),
        history: [
          { tool: "read_file", args: { path: "/a" }, needsConfirmation: false, ok: true, result: "x".repeat(20_000) },
          { tool: "bash", args: { command: "make" }, needsConfirmation: true, ok: false, result: "Cancelled by you." },
        ],
      },
      { home: "/h", folders: [] },
    );
    expect(msgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "assistant", "tool"]);
    expect(msgs[3].content.length).toBeLessThan(12_100);
    expect(msgs[5].content).toBe("ERROR: Cancelled by you.");
  });

  it("splits the final answer into a headline and a result", () => {
    expect(splitFinal("## Cleaned up 3 files\nMoved them to Archive.")).toEqual({ headline: "Cleaned up 3 files", result: "Moved them to Archive." });
    expect(splitFinal("Your folder is 2 GB. Most of it is videos.").headline).toBe("Your folder is 2 GB.");
    expect(splitFinal("Answer: Downloads uses **2.1GB** of space.").headline).toBe("Downloads uses 2.1GB of space.");
  });

  it("drops the think flag for models that don't support it", async () => {
    const { fetch, bodies } = stubOllama([{ status: 400, error: '"llama3.1:8b" does not support thinking' }, { content: "Hi\nthere" }]);
    const p = new OllamaProvider({ baseUrl: "http://x", model: "llama3.1:8b" }, fetch, ctx);
    expect(await p.next(input("hi"), signal)).toMatchObject({ type: "final", headline: "Hi" });
    expect(bodies[0]).toHaveProperty("think", false);
    expect(bodies[1]).not.toHaveProperty("think");
  });

  it("warms up with exactly what a task sends first (no reload, cached prefix)", async () => {
    const { fetch, bodies } = stubOllama([{ content: "x" }, { content: "Hi\nthere" }]);
    const p = provider(fetch);
    await p.warm();
    await p.next(input("hi"), signal);
    const [warm, real] = bodies as { options: Record<string, number>; messages: { role: string; content: string }[]; tools: unknown[]; model: string }[];
    expect(warm.options).toEqual({ ...real.options, num_predict: 1 });
    expect(warm.model).toBe(real.model);
    expect(warm.tools).toEqual(real.tools);
    expect(warm.messages).toEqual([real.messages[0]]); // the same system prompt, so Ollama reuses it
  });

  it("lists installed models", async () => {
    const { fetch } = stubOllama([]);
    expect(await listModels(fetch, "http://localhost:11434")).toEqual([{ name: "qwen3:8b", size: 5e9, parameterSize: "8.2B" }]);
  });
});

describe("permissions", () => {
  it("read-only shell commands run without asking; everything else asks", () => {
    for (const ok of ["ls -la ~/Projects", "git status", "cat a.txt | wc -l", "find . -name '*.ts'"]) expect(isReadOnlyCommand(ok), ok).toBe(true);
    for (const no of ["rm -rf build", "ls > x", "echo $(id)", "find . -delete", "npm test", "git push", "ls && rm a"]) expect(isReadOnlyCommand(no), no).toBe(false);
    expect(needsConfirmation("bash", { command: "pnpm install" })).toBe(true);
    expect(needsConfirmation("bash", { command: "du -sh ." })).toBe(false);
    expect(needsConfirmation("edit_file", {})).toBe(true);
    expect(needsConfirmation("write_file", {})).toBe(true);
    expect(needsConfirmation("read_file", {})).toBe(false);
    expect(describeConfirmation("edit_file", { path: "/a/README.md" })).toBe("Confirm: edit README.md");
  });
});

describe("Orchestrator + Ollama end to end (stub server)", () => {
  function setup(replies: Reply[], fallback = true) {
    const { fetch, bodies } = stubOllama(replies);
    const ft = fakeTools();
    let n = 0;
    const orch = new Orchestrator({
      resolveProvider: async () => provider(fetch),
      ...(fallback ? { resolveFallback: async (reason: string) => new CloudDiversionProvider(reason) } : {}),
      tools: ft.tools,
      newId: () => `t${++n}`,
    });
    return { orch, bodies, calls: ft.calls };
  }

  it("runs a multi-step task: read-only steps run, the edit waits for Confirm, the bash check runs", async () => {
    const { orch, bodies, calls } = setup([
      tool("list_dir", { path: "/Users/me/Projects/app" }),
      tool("read_file", { path: "/Users/me/Projects/app/README.md" }),
      tool("edit_file", { path: "/Users/me/Projects/app/README.md", old_string: "TODO: docs", new_string: "Docs: see wiki" }),
      tool("bash", { command: "grep -c Docs README.md" }),
      { content: "Updated the README\nReplaced the TODO line in /Users/me/Projects/app/README.md." },
    ]);
    const t = orch.submit({ prompt: "replace the TODO in my app's README" });
    const waiting = await until(orch, t.id, "needs_input", "done", "failed");
    expect(waiting.status).toBe("needs_input");
    expect(waiting.headline).toBe("Confirm: edit README.md");
    expect(calls.map((c) => c.tool)).toEqual(["list_dir", "read_file"]);
    expect(orch.pendingCall(t.id)?.tool).toBe("edit_file");

    orch.respond(t.id, true);
    const done = await until(orch, t.id, "done", "failed", "too_complex");
    expect(done.status).toBe("done");
    expect(done.headline).toBe("Updated the README");
    expect(done.story).toBe("4 steps on this Mac: list_dir, read_file, edit_file, bash.");
    expect(calls.map((c) => [c.tool, c.confirmed])).toEqual([
      ["list_dir", false],
      ["read_file", false],
      ["edit_file", true],
      ["bash", false],
    ]);
    // The model saw every earlier result.
    const lastMsgs = bodies[bodies.length - 1].messages as { role: string; content: string }[];
    expect(lastMsgs.filter((m) => m.role === "tool").map((m) => m.content)).toContain("Edited README.md (1 replacement)");
    expect(() => TaskSchema.parse(done)).not.toThrow();
  });

  it("doesn't re-run a call that just failed the same way", async () => {
    const { fetch } = stubOllama([
      tool("bash", { command: "du -sh ~/Downloads", cwd: "/Users/me" }),
      tool("bash", { cwd: "/Users/me", command: "du -sh ~/Downloads" }),
      tool("bash", { command: "du -sh ~/Downloads" }),
      { content: "Downloads uses 2.1 GB\n2.1G ~/Downloads" },
    ]);
    const calls: string[] = [];
    const tools: ToolExecutor = {
      async run(_t, args) {
        calls.push(JSON.stringify(args));
        return args.cwd ? { ok: false, result: "cwd /Users/me: outside your allowed folders" } : { ok: true, result: "exit code 0\nstdout:\n2.1G" };
      },
    };
    const orch = new Orchestrator({ resolveProvider: async () => provider(fetch), tools, newId: () => "t1" });
    const t = orch.submit({ prompt: "downloads size" });
    const done = await until(orch, t.id, "done", "failed");
    expect(calls).toHaveLength(2);
    expect(done.toolCalls[1].result).toMatch(/already tried exactly this/);
    expect(done.headline).toBe("Downloads uses 2.1 GB");
  });

  it("automatic mode runs changes without asking, but a permission request still waits", async () => {
    const { fetch } = stubOllama([
      tool("bash", { command: "osascript -e 'tell application \"Finder\" to empty trash'" }),
      tool("ask_permission", { pane: "automation", reason: "Glint needs to control Finder to empty the Trash." }),
      { content: "Emptied the Trash\nDone." },
    ]);
    const ft = fakeTools();
    let n = 0;
    const orch = new Orchestrator({ resolveProvider: async () => provider(fetch), tools: ft.tools, autoApprove: () => true, newId: () => `t${++n}` });
    const t = orch.submit({ prompt: "clear trash" });
    const waiting = await until(orch, t.id, "needs_input", "done", "failed");
    expect(waiting.status).toBe("needs_input");
    expect(waiting.headline).toBe("Permission needed: Automation");
    expect(ft.calls.map((c) => [c.tool, c.confirmed])).toEqual([["bash", true]]); // ran without asking
    orch.respond(t.id, true);
    const done = await until(orch, t.id, "done", "failed");
    expect(done.headline).toBe("Emptied the Trash");
  });

  it('"Allow for this task" approves later changes without asking again', async () => {
    const { orch, calls } = setup([tool("bash", { command: "pnpm install" }), tool("bash", { command: "pnpm build" }), { content: "Built\nAll good." }]);
    const t = orch.submit({ prompt: "install and build" });
    await until(orch, t.id, "needs_input");
    orch.respond(t.id, true, { forTask: true });
    const done = await until(orch, t.id, "done", "failed");
    expect(done.status).toBe("done");
    expect(calls.map((c) => c.confirmed)).toEqual([true, true]);
  });

  it("escalation diverts to the cloud stub and keeps the local steps", async () => {
    const { orch } = setup([tool("list_dir", { path: "/x" }), tool("escalate_to_cloud", { reason: "needs live web data" })]);
    const t = orch.submit({ prompt: "compare my files with today's prices" });
    const done = await until(orch, t.id, "done", "failed");
    expect(done.status).toBe("done");
    expect(done.runtime).toBe("byok");
    expect(done.headline).toMatch(/cloud model/i);
    expect(done.story).toContain("needs live web data");
    expect(done.toolCalls).toHaveLength(1);
  });

  it("without a fallback, escalation fails clearly", async () => {
    const { orch } = setup([tool("escalate_to_cloud", { reason: "needs images" })], false);
    const t = orch.submit({ prompt: "describe this photo" });
    const done = await until(orch, t.id, "done", "failed");
    expect(done).toMatchObject({ status: "failed", headline: "Needs a stronger model" });
  });

  it("Stop ends a task that is waiting for confirmation, without running the tool", async () => {
    const { orch, calls } = setup([tool("bash", { command: "rm -rf build" })]);
    const t = orch.submit({ prompt: "clean the build" });
    await until(orch, t.id, "needs_input");
    expect(orch.cancel(t.id)).toBe(true);
    const done = await until(orch, t.id, "failed");
    expect(done.headline).toBe("Stopped");
    expect(calls).toHaveLength(0);
  });

  it("Stop works on a running task and on a queued one", async () => {
    const { fetch } = stubOllama([tool("bash", { command: "ls" })]);
    const hanging: ToolExecutor = { run: () => new Promise(() => {}) };
    let n = 0;
    const orch = new Orchestrator({ resolveProvider: async () => provider(fetch), tools: hanging, newId: () => `t${++n}` });
    const a = orch.submit({ prompt: "a" });
    const b = orch.submit({ prompt: "b" });
    await until(orch, a.id, "running");
    await new Promise((r) => setTimeout(r, 10)); // a is now stuck inside the tool
    expect(orch.get(b.id)!.status).toBe("queued");
    orch.cancel(b.id);
    expect(orch.get(b.id)).toMatchObject({ status: "failed", headline: "Stopped" });
    orch.cancel(a.id);
    expect((await until(orch, a.id, "failed")).headline).toBe("Stopped");
  });
});
