import { describe, expect, it } from "vitest";
import type { ToolCall } from "@glint/shared";
import { CLAUDE_TOOLS, ClaudeProvider, OpenAiCompatibleProvider, cloudProvider, speedLine } from "./cloud";
import { ESCALATE_TOOL, type AgentContext } from "./ollama";
import type { ProviderInput } from "./types";

const ctx = async (): Promise<AgentContext> => ({ home: "/Users/me", folders: ["/Users/me/Documents"], now: new Date("2026-12-17T10:00:00Z") });
const signal = new AbortController().signal;

/** A fetch that answers each request with the next canned JSON body and records what was sent. */
function fakeFetch(replies: { status?: number; body: unknown }[]) {
  const sent: { url: string; body: Record<string, unknown>; headers: Headers }[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    sent.push({ url, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>, headers: new Headers(init?.headers) });
    const r = replies.shift() ?? { status: 500, body: { error: { message: "no more replies" } } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  };
  return { fn, sent };
}

const usage = { input_tokens: 1200, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
const claudeMsg = (content: unknown[], stop_reason = "end_turn", u = usage) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content,
  stop_reason,
  stop_sequence: null,
  usage: u,
});

const input = (history: ToolCall[] = []): ProviderInput => ({ prompt: "open TextEdit", frontApp: "TextEdit", selectedText: null, attachments: [], history });
const done = (tool: ToolCall["tool"], args: Record<string, unknown>, result: string): ToolCall => ({ tool, args, result, ok: true, needsConfirmation: false });

describe("Claude brain", () => {
  it("offers Glint's tools (not the hand-off) and asks for one fast step at a time", async () => {
    const thinking = { type: "thinking", thinking: "", signature: "sig-abc" };
    const f = fakeFetch([
      { body: claudeMsg([thinking, { type: "text", text: "Let me look at TextEdit." }, { type: "tool_use", id: "toolu_1", name: "ui_tree", input: {} }], "tool_use") },
      { body: claudeMsg([{ type: "text", text: "Wrote a line\nTyped a short greeting into the document." }], "end_turn", { ...usage, cache_read_input_tokens: 1000, input_tokens: 300 }) },
    ]);
    const p = new ClaudeProvider({ apiKey: "sk-ant-test-key-000000000000", model: "claude-opus-5-5" }, f.fn, ctx);

    const step1 = await p.next(input(), signal);
    expect(step1).toEqual({ type: "tool", tool: "ui_tree", args: {}, note: "Let me look at TextEdit." });

    const req = f.sent[0];
    expect(req.url).toBe("https://api.anthropic.com/v1/messages");
    expect(req.headers.get("authorization")).toBe("Bearer sk-ant-test-key-000000000000");
    expect(req.body.model).toBe("claude-opus-5-5");
    expect(req.body.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    expect(req.body.output_config).toEqual({ effort: "low" });
    expect(req.body).not.toHaveProperty("thinking"); // always on for Opus 5.5; disabling it is a 400
    const names = (req.body.tools as { name: string }[]).map((t) => t.name);
    expect(names).toContain("ui_type");
    expect(names).not.toContain(ESCALATE_TOOL);
    expect(String(req.body.system)).not.toContain(ESCALATE_TOOL);

    const step2 = await p.next(input([done("ui_tree", {}, "App: TextEdit\n[1] TextArea (0,0 10×10)")]), signal);
    expect(step2).toMatchObject({ type: "final", headline: "Wrote a line", result: "Typed a short greeting into the document." });
    if (step2.type === "final") expect(step2.story).toMatch(/Claude · claude-opus-5-5: 2 calls, .* s model time/);

    // The second request replays Claude's own turn unchanged (thinking signature included) and answers its tool id.
    const msgs = f.sent[1].body.messages as { role: string; content: unknown }[];
    expect(msgs[1]).toEqual({
      role: "assistant",
      content: [thinking, { type: "text", text: "Let me look at TextEdit." }, { type: "tool_use", id: "toolu_1", name: "ui_tree", input: {} }],
    });
    expect(msgs[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "App: TextEdit\n[1] TextArea (0,0 10×10)" }] });
    // The system prompt and the first user message are byte-identical across steps (cache + preserved thinking).
    expect(f.sent[1].body.system).toBe(f.sent[0].body.system);
    expect(msgs[0]).toEqual((f.sent[0].body.messages as unknown[])[0]);
  });

  it("tells steps it didn't take itself (saved steps, a hand-off) as text, not as tool turns without thinking", () => {
    const p = new ClaudeProvider({ apiKey: "k", model: "m" }, fakeFetch([]).fn, ctx);
    const msgs = p.messages(input([done("open", { target: "Brave" }, "Opened Brave"), { ...done("bash", { command: "ls" }, "denied"), ok: false }]));
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe("user");
    expect(String(msgs[0].content)).toContain("<steps-already-done>");
    expect(String(msgs[0].content)).toContain('1. open {"target":"Brave"} → Opened Brave');
    expect(String(msgs[0].content)).toContain('2. bash {"command":"ls"} → ERROR: denied');
  });

  it("explains a rejected key", async () => {
    const f = fakeFetch([{ status: 401, body: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } } }]);
    const p = new ClaudeProvider({ apiKey: "bad", model: "claude-opus-5-5" }, f.fn, ctx);
    await expect(p.next(input(), signal)).rejects.toThrow("Claude rejected the API key");
  });

  it("tool definitions use Claude's shape", () => {
    const t = CLAUDE_TOOLS.find((x) => x.name === "ui_click")!;
    expect(t.input_schema).toMatchObject({ type: "object", required: ["id"] });
  });
});

describe("OpenAI-compatible brain", () => {
  it("echoes the tool-call id and reads the final answer", async () => {
    const f = fakeFetch([
      { body: { choices: [{ message: { content: null, tool_calls: [{ id: "call_9", type: "function", function: { name: "ui_tree", arguments: "{}" } }] } }], usage: { prompt_tokens: 900, completion_tokens: 12 } } },
      { body: { choices: [{ message: { content: "Done\nTyped it." } }], usage: { prompt_tokens: 1000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 800 } } } },
    ]);
    const p = new OpenAiCompatibleProvider({ apiKey: "sk-test", model: "kimi-k2", baseUrl: "https://api.moonshot.ai/v1/", label: "Kimi" }, f.fn, ctx);
    expect(await p.next(input(), signal)).toEqual({ type: "tool", tool: "ui_tree", args: {} });
    const step = await p.next(input([done("ui_tree", {}, "tree")]), signal);
    expect(step).toMatchObject({ type: "final", headline: "Done", result: "Typed it." });

    expect(f.sent[0].url).toBe("https://api.moonshot.ai/v1/chat/completions");
    expect(f.sent[0].headers.get("authorization")).toBe("Bearer sk-test");
    expect(f.sent[0].body.parallel_tool_calls).toBe(false);
    const msgs = f.sent[1].body.messages as Record<string, unknown>[];
    expect(msgs[2]).toMatchObject({ role: "assistant", tool_calls: [{ id: "call_9" }] });
    expect(msgs[3]).toEqual({ role: "tool", tool_call_id: "call_9", content: "tree" });
  });

  it("explains a rejected key", async () => {
    const f = fakeFetch([{ status: 401, body: { error: { message: "Incorrect API key" } } }]);
    const p = cloudProvider({ vendor: "openai", apiKey: "sk-x", model: "gpt-5" }, f.fn, ctx);
    await expect(p.next(input(), signal)).rejects.toThrow("OpenAI rejected the API key");
    expect(f.sent[0].url).toBe("https://api.openai.com/v1/chat/completions");
  });
});

describe("speed line", () => {
  it("sums model time and cache share", () => {
    expect(
      speedLine("Claude · x", [
        { ms: 2000, inputTokens: 1000, cachedTokens: 0, outputTokens: 50 },
        { ms: 1000, inputTokens: 200, cachedTokens: 800, outputTokens: 20 },
      ]),
    ).toBe("Claude · x: 2 calls, 3.0 s model time (avg 1.5 s), 70 tokens out, 40% of input from cache.");
  });
});

describe("Claude Auto", () => {
  const ladder = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"] as const;
  const toolUse = (id: string, name: string, input: unknown) => claudeMsg([{ type: "thinking", thinking: "", signature: `sig-${id}` }, { type: "tool_use", id, name, input }], "tool_use");

  it("starts simple tasks on Haiku and moves up when Haiku asks, keeping earlier turns and the prompt unchanged", async () => {
    const f = fakeFetch([
      { body: toolUse("toolu_1", "ui_tree", {}) }, // Haiku looks
      { body: toolUse("toolu_2", "ask_stronger_model", { reason: "the layout is confusing" }) }, // Haiku gives up
      { body: toolUse("toolu_3", "ui_click", { id: 2 }) }, // Sonnet acts
      { body: claudeMsg([{ type: "text", text: "Clicked it\nDone." }]) },
    ]);
    const p = new ClaudeProvider({ apiKey: "k", model: "claude-opus-5-5", ladder }, f.fn, ctx);
    expect(p.name).toBe("Claude Auto");

    expect(await p.next(input(), signal)).toMatchObject({ type: "tool", tool: "ui_tree" });
    const h1 = [done("ui_tree", {}, "tree")];
    expect(await p.next(input(h1), signal)).toMatchObject({ type: "tool", tool: "ui_click", args: { id: 2 } });
    const final = await p.next(input([...h1, done("ui_click", { id: 2 }, "Pressed")]), signal);

    expect(f.sent.map((r) => r.body.model)).toEqual(["claude-haiku-5-5", "claude-haiku-5-5", "claude-sonnet-5-5", "claude-sonnet-5-5"]);
    // Same system prompt and tools on every model (thinking blocks stay valid after the move), with the hand-up tool.
    for (const r of f.sent) {
      expect(r.body.system).toBe(f.sent[0].body.system);
      expect(r.body.tools).toEqual(f.sent[0].body.tools);
    }
    expect((f.sent[0].body.tools as { name: string }[]).map((t) => t.name)).toContain("ask_stronger_model");
    // Sonnet's request is Haiku's request again: Haiku's dropped hand-up reply isn't in it.
    expect(f.sent[2].body.messages).toEqual(f.sent[1].body.messages);
    expect((f.sent[3].body.messages as { content: unknown }[])[1].content).toEqual([
      { type: "thinking", thinking: "", signature: "sig-toolu_1" },
      { type: "tool_use", id: "toolu_1", name: "ui_tree", input: {} },
    ]);
    expect(final.type === "final" && final.story).toMatch(/Route: Haiku 5\.5 \(quick action\) → Sonnet 5\.5 \(asked: the layout is confusing\)\. Haiku 5\.5: 2 calls.*Sonnet 5\.5: 2 calls/);
  });

  it("moves up after two failed steps and starts planning work on Opus", async () => {
    const f = fakeFetch([{ body: claudeMsg([{ type: "text", text: "Ok\nok" }]) }, { body: claudeMsg([{ type: "text", text: "Ok\nok" }]) }]);
    const p = new ClaudeProvider({ apiKey: "k", model: "x", ladder }, f.fn, ctx);
    const bad = (n: number) => ({ ...done("ui_click", { id: n }, "missing"), ok: false });
    // A fresh task whose history already has two failures (e.g. resumed): Haiku is picked, then moved up at once.
    await p.next(input([bad(1), bad(2)]), signal);
    expect(f.sent[0].body.model).toBe("claude-sonnet-5-5");

    const q = new ClaudeProvider({ apiKey: "k", model: "x", ladder }, f.fn, ctx);
    await q.next({ ...input(), prompt: "refactor the settings code in my repo" }, signal);
    expect(f.sent[1].body.model).toBe("claude-opus-5-5");
  });

  it("Opus asking for a stronger model ends the task with its reason", async () => {
    const f = fakeFetch([{ body: toolUse("toolu_1", "ask_stronger_model", { reason: "needs a human" }) }]);
    const p = new ClaudeProvider({ apiKey: "k", model: "x", ladder }, f.fn, ctx);
    const step = await p.next({ ...input(), prompt: "organise my Downloads folder" }, signal);
    expect(step).toMatchObject({ type: "final", headline: "This is beyond what I can do", result: "needs a human" });
  });
});
