import Anthropic from "@anthropic-ai/sdk";
import type { ByokProvider, ToolCall, ToolName } from "@glint/shared";
import type { FetchLike } from "./apiClient";
import { buildUserMessage } from "./context";
import { splitUi } from "./genui";
import { ESCALATE_TOOL, TOOL_NAMES, TOOL_SPECS, resultText, splitFinal, story, systemPrompt, userMessage, type AgentContext } from "./ollama";
import { modelLabel, pickTier, shouldEscalate, DEFAULT_LADDER, type Tier } from "./route";
import { matchPrompt, parseMatch, type Matcher } from "./recipes";
import type { LlmProvider, ProviderInput, ProviderStep } from "./types";

/**
 * Hosted "brains" behind the same LlmProvider protocol as Ollama: Claude (Anthropic SDK) and any
 * OpenAI-compatible chat API (OpenAI, Kimi, OpenRouter, Groq, DeepSeek, Ollama's /v1). Tools still run on the Mac
 * through the orchestrator; only the conversation (request, context, tool results) goes to the provider.
 *
 * One provider instance serves one task, so it can keep what the API returned for each step (Claude's thinking
 * blocks, tool-call ids) and send it back unchanged: Claude Opus 5.5 rejects edited history, and the unchanged
 * prefix is what the prompt cache reuses.
 */

export type Effort = "low" | "medium" | "high";

export const DEFAULT_CLOUD_MODELS: Record<ByokProvider, string> = {
  anthropic: "claude-opus-5-5",
  openai: "gpt-5",
  kimi: "kimi-k2-turbo-preview",
};

export const DEFAULT_BASE_URLS: Record<Exclude<ByokProvider, "anthropic">, string> = {
  openai: "https://api.openai.com/v1",
  kimi: "https://api.moonshot.ai/v1",
};

/** The hosted model sees every tool but the hand-off (there's nothing stronger to hand to). */
const CLOUD_TOOLS = TOOL_SPECS.filter((t) => t.function.name !== ESCALATE_TOOL);

export class CloudError extends Error {}

/** Timing per model request, for the task's story line ("4 calls · 7.9 s model time"). */
export interface CallStat {
  /** Which model answered (Claude Auto uses several). */
  model?: string;
  ms: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

export function speedLine(label: string, stats: CallStat[]): string {
  if (stats.length === 0) return "";
  const ms = stats.reduce((n, s) => n + s.ms, 0);
  const input = stats.reduce((n, s) => n + s.inputTokens + s.cachedTokens, 0);
  const cached = stats.reduce((n, s) => n + s.cachedTokens, 0);
  const out = stats.reduce((n, s) => n + s.outputTokens, 0);
  const share = input ? Math.round((cached / input) * 100) : 0;
  return `${label}: ${stats.length} call${stats.length === 1 ? "" : "s"}, ${(ms / 1000).toFixed(1)} s model time (avg ${(ms / stats.length / 1000).toFixed(1)} s), ${out} tokens out, ${share}% of input from cache.`;
}

function finalStep(text: string, history: ToolCall[], speed: string): ProviderStep {
  const { text: body, ui } = splitUi(text);
  const { headline, result } = body ? splitFinal(body) : { headline: "Here you go", result: "" };
  return {
    type: "final",
    headline,
    story: [story(history), speed].filter(Boolean).join(" "),
    result: ui ? `${result}\n\n\`\`\`ui\n${ui}\n\`\`\`` : result,
  };
}

const firstLine = (s: string) => s.split("\n").find((l) => l.trim())?.trim().slice(0, 120);

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/* ---------------- Claude ---------------- */

export interface ClaudeConfig {
  apiKey: string;
  /** The model, or with `ladder` (Claude Auto) the fallback name only. */
  model: string;
  /**
   * Claude Auto: [simple, standard, complex] models. The task starts on the tier `pickTier` chooses and moves up
   * when a step shows the model isn't managing (route.ts).
   */
  ladder?: readonly [string, string, string];
  /** How much Claude thinks before each step: the main speed control on Claude Opus 5.5 (thinking is always on). */
  effort?: Effort;
  maxTokens?: number;
}

const toClaude = (t: (typeof TOOL_SPECS)[number]): Anthropic.Tool => ({
  name: t.function.name,
  description: t.function.description,
  input_schema: t.function.parameters as Anthropic.Tool.InputSchema,
});

export const CLAUDE_TOOLS: Anthropic.Tool[] = CLOUD_TOOLS.map(toClaude);

/** Claude Auto only: how a cheaper model hands the task up. Same tools and prompt on every tier (see below). */
export const STRONGER_TOOL = "ask_stronger_model";
export const ROUTED_TOOLS: Anthropic.Tool[] = [
  ...CLAUDE_TOOLS,
  {
    name: STRONGER_TOOL,
    description:
      "Hand the rest of this task to a stronger model. Use it when the task is clearly beyond you: you keep failing, or it needs careful multi-step planning or reasoning you can't do reliably. Don't use it for things a tool can do.",
    input_schema: { type: "object", properties: { reason: { type: "string", description: "One short sentence: why." } }, required: ["reason"] },
  },
];
const ROUTED_PROMPT_LINE = `- If the task turns out to be beyond you, call ${STRONGER_TOOL} instead of guessing.`;

/** Steps already taken for this request, as the model reads them when it takes over. */
export function alreadyDone(steps: readonly ToolCall[]): string {
  const lines = steps.map((c, i) => `${i + 1}. ${c.tool} ${JSON.stringify(c.args)} → ${resultText(c)}`);
  return `<steps-already-done>\nThese steps were already taken on this Mac for this request (the last result is the current state). Continue from here; don't repeat them.\n${lines.join("\n")}\n</steps-already-done>`;
}

/** Saved-steps matcher: a small, fast Claude model says which saved routine (if any) is exactly this request. */
export function claudeMatcher(apiKey: string, fetchFn: FetchLike, model = "claude-haiku-5-5"): Matcher {
  const client = new Anthropic({ apiKey, fetch: fetchFn as unknown as typeof fetch, dangerouslyAllowBrowser: true, maxRetries: 1 });
  return async (request, candidates, signal) => {
    const t0 = now();
    const res = await client.messages.create(
      {
        model,
        max_tokens: 16,
        // A one-number answer: no thinking needed (Haiku 5.5 accepts disabled at effort high or below).
        thinking: { type: "disabled" },
        output_config: { effort: "low" },
        messages: [{ role: "user", content: matchPrompt(request, candidates) }],
      },
      { signal },
    );
    const reply = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    console.info(`[glint] saved-steps match by ${model}: "${reply.trim()}" in ${Math.round(now() - t0)} ms`);
    return parseMatch(reply, candidates);
  };
}

/** Claude's own error text, without the SDK's status prefix noise. */
function claudeError(e: unknown): Error {
  if (e instanceof Anthropic.AuthenticationError) return new CloudError("Claude rejected the API key. Check it in Settings → Brain.");
  if (e instanceof Anthropic.PermissionDeniedError) return new CloudError("This Claude API key can't use that model.");
  if (e instanceof Anthropic.NotFoundError) return new CloudError("Claude doesn't know that model name. Check it in Settings → Brain.");
  if (e instanceof Anthropic.RateLimitError) return new CloudError("Claude rate limit reached. Wait a moment and try again.");
  if (e instanceof Anthropic.APIConnectionError) return new CloudError("Can't reach api.anthropic.com. Check the internet connection.");
  if (e instanceof Anthropic.APIError) return new CloudError(`Claude: ${e.message}`);
  return e instanceof Error ? e : new Error(String(e));
}

export class ClaudeProvider implements LlmProvider {
  readonly runtime = "byok" as const;
  readonly name: string;
  readonly stats: CallStat[] = [];
  /** Claude Auto: each model the task used and why it moved there. */
  readonly route: { model: string; reason: string }[] = [];
  private readonly client: Anthropic;
  /**
   * What Claude returned for history[i] (thinking + tool_use), replayed unchanged on later steps, also after a
   * move up: the system prompt and tools are identical on every tier, so the earlier turns stay valid.
   */
  private readonly turns: Anthropic.ContentBlock[][] = [];
  /** Fixed for the task: the system prompt must stay byte-identical across steps. */
  private system: string | null = null;
  private tier: Tier | null = null;
  /** History length when the task last moved up (escalation only looks at steps after it). */
  private since = 0;

  constructor(
    private readonly cfg: ClaudeConfig,
    fetchFn: FetchLike,
    private readonly context: () => Promise<AgentContext>,
  ) {
    this.name = cfg.ladder ? "Claude Auto" : `Claude · ${cfg.model}`;
    this.client = new Anthropic({
      apiKey: cfg.apiKey,
      fetch: fetchFn as unknown as typeof fetch,
      // Runs in the app's webview, but the key is the user's own and requests go through Tauri's HTTP client.
      dangerouslyAllowBrowser: true,
      maxRetries: 2,
    });
  }

  /** The model the next request goes to. */
  get model(): string {
    return this.cfg.ladder && this.tier !== null ? this.cfg.ladder[this.tier] : this.cfg.model;
  }

  /** The conversation so far, in the Messages API shape. */
  messages(input: ProviderInput): Anthropic.MessageParam[] {
    const out: Anthropic.MessageParam[] = [];
    for (const t of input.prior ?? []) {
      out.push({ role: "user", content: buildUserMessage({ prompt: t.prompt }) }, { role: "assistant", content: t.answer || "(no answer)" });
    }
    // Steps taken before this provider started (saved steps replayed, a quick action, a hand-off from the local
    // model) carry no thinking blocks of Claude's own, so they are told as text, not replayed as tool turns.
    const known = input.history.findIndex((_, i) => this.turns[i]);
    const before = known < 0 ? input.history.length : known;
    const done = input.history.slice(0, before);
    out.push({ role: "user", content: done.length ? `${userMessage(input)}\n\n${alreadyDone(done)}` : userMessage(input) });
    input.history.forEach((c, i) => {
      if (i < before) return;
      const kept = this.turns[i];
      const keptUse = kept?.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      // A step this instance didn't produce (e.g. after a hand-off from the local model): describe it plainly.
      const id = keptUse?.id ?? `toolu_glint_${i}`;
      const assistant: Anthropic.ContentBlockParam[] = keptUse ? kept : [{ type: "tool_use", id, name: c.tool, input: c.args }];
      out.push(
        { role: "assistant", content: assistant },
        { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: resultText(c), ...(c.ok === false ? { is_error: true } : {}) }] },
      );
    });
    return out;
  }

  private moveUp(reason: string, at: number) {
    if (!this.cfg.ladder || this.tier === null || this.tier >= 2) return false;
    this.tier = (this.tier + 1) as Tier;
    this.since = at;
    this.route.push({ model: this.model, reason });
    console.info(`[glint] Claude Auto: moving up to ${this.model} (${reason})`);
    return true;
  }

  private async request(input: ProviderInput, signal: AbortSignal): Promise<Anthropic.Message> {
    const routed = !!this.cfg.ladder;
    const t0 = now();
    let res: Anthropic.Message;
    try {
      res = await this.client.messages.create(
        {
          model: this.model,
          max_tokens: this.cfg.maxTokens ?? 16_000,
          system: this.system!,
          tools: routed ? ROUTED_TOOLS : CLAUDE_TOOLS,
          // One action per step: the orchestrator confirms and runs them one at a time.
          tool_choice: { type: "auto", disable_parallel_tool_use: true },
          output_config: { effort: this.cfg.effort ?? "low" },
          // Cache the longest unchanged prefix (system + tools + earlier steps) on every request.
          cache_control: { type: "ephemeral" },
          messages: this.messages(input),
        },
        { signal },
      );
    } catch (e) {
      if (signal.aborted) throw e;
      throw claudeError(e);
    }
    const u = res.usage;
    this.stats.push({
      model: this.model,
      ms: now() - t0,
      inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
      cachedTokens: u.cache_read_input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
    });
    console.info(`[glint] ${this.model} step ${input.history.length + 1}: ${Math.round(this.stats[this.stats.length - 1].ms)} ms`, u);
    return res;
  }

  /** The story's last part: the route (Claude Auto) and the speed per model. */
  private speed(): string {
    if (!this.cfg.ladder) return speedLine(this.name, this.stats);
    const path = this.route.map((r) => `${modelLabel(r.model)} (${r.reason})`).join(" → ");
    const models = [...new Set(this.stats.map((s) => s.model ?? ""))];
    return [`Route: ${path}.`, ...models.map((m) => speedLine(modelLabel(m), this.stats.filter((s) => s.model === m)))].join(" ");
  }

  async next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep> {
    const routed = !!this.cfg.ladder;
    if (this.system === null) {
      const base = systemPrompt(await this.context(), { cloud: true });
      this.system = routed ? `${base}\n${ROUTED_PROMPT_LINE}` : base;
    }
    if (routed && this.tier === null) {
      const pick = pickTier(input);
      this.tier = pick.tier;
      this.route.push({ model: this.model, reason: pick.reason });
    }
    if (routed) {
      const why = shouldEscalate(input.history, this.tier!, this.since);
      if (why) this.moveUp(why, input.history.length);
    }

    for (;;) {
      const res = await this.request(input, signal);
      if (res.stop_reason === "refusal") {
        return { type: "final", headline: "Claude declined this request", story: story(input.history), result: "Claude's safety checks stopped this request." };
      }
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      const use = res.content.find((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");

      if (use?.name === STRONGER_TOOL && routed) {
        const reason = String((use.input as { reason?: unknown })?.reason ?? "asked for a stronger model").slice(0, 80);
        // That reply is dropped (it was the last turn, so the earlier ones are unchanged) and the stronger model answers instead.
        if (this.moveUp(`asked: ${reason}`, input.history.length)) continue;
        return finalStep(`This is beyond what I can do\n${reason}`, input.history, this.speed());
      }
      if (use) {
        if (!TOOL_NAMES.has(use.name)) throw new CloudError(`Claude called a tool Glint doesn't have (${use.name}).`);
        this.turns[input.history.length] = res.content;
        const note = firstLine(text);
        return { type: "tool", tool: use.name as ToolName, args: (use.input ?? {}) as Record<string, unknown>, ...(note ? { note } : {}) };
      }
      if (!text) {
        if (routed && this.moveUp("empty answer", input.history.length)) continue;
        throw new CloudError(res.stop_reason === "max_tokens" ? "Claude ran out of output tokens before answering." : "Claude returned an empty answer.");
      }
      return finalStep(text, input.history, this.speed());
    }
  }
}

/* ---------------- OpenAI-compatible ---------------- */

export interface OpenAiConfig {
  apiKey: string;
  model: string;
  /** e.g. https://api.openai.com/v1, https://api.moonshot.ai/v1, https://openrouter.ai/api/v1 */
  baseUrl: string;
  label?: string;
}

interface OaiToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
interface OaiMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: OaiToolCall[];
  tool_call_id?: string;
}
interface OaiResponse {
  choices?: { message?: { content?: string | null; tool_calls?: OaiToolCall[] }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
  error?: { message?: string };
}

const parseArgs = (s: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(s || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly runtime = "byok" as const;
  readonly name: string;
  readonly stats: CallStat[] = [];
  /** The tool call the API returned for history[i] (its id is echoed in the tool result). */
  private readonly calls: OaiToolCall[] = [];
  private system: string | null = null;

  constructor(
    private readonly cfg: OpenAiConfig,
    private readonly fetchFn: FetchLike,
    private readonly context: () => Promise<AgentContext>,
  ) {
    this.name = `${cfg.label ?? "OpenAI"} · ${cfg.model}`;
  }

  messages(input: ProviderInput, system: string): OaiMessage[] {
    const out: OaiMessage[] = [{ role: "system", content: system }];
    for (const t of input.prior ?? []) out.push({ role: "user", content: buildUserMessage({ prompt: t.prompt }) }, { role: "assistant", content: t.answer });
    out.push({ role: "user", content: userMessage(input) });
    input.history.forEach((c, i) => {
      const call = this.calls[i] ?? { id: `call_glint_${i}`, type: "function" as const, function: { name: c.tool, arguments: JSON.stringify(c.args) } };
      out.push({ role: "assistant", content: null, tool_calls: [call] }, { role: "tool", tool_call_id: call.id, content: resultText(c) });
    });
    return out;
  }

  async next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep> {
    this.system ??= systemPrompt(await this.context(), { cloud: true });
    const url = `${this.cfg.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const t0 = now();
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.cfg.apiKey}` },
        body: JSON.stringify({ model: this.cfg.model, messages: this.messages(input, this.system), tools: CLOUD_TOOLS, parallel_tool_calls: false }),
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new CloudError(`Can't reach ${new URL(url).host}. Check the internet connection and the address in Settings → Brain.`);
    }
    const raw = await res.text();
    let body: OaiResponse = {};
    try {
      body = JSON.parse(raw) as OaiResponse;
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      if (res.status === 401) throw new CloudError(`${this.cfg.label ?? "The provider"} rejected the API key. Check it in Settings → Brain.`);
      throw new CloudError(`${this.cfg.label ?? "Model API"}: ${body.error?.message ?? (raw.slice(0, 200) || `HTTP ${res.status}`)}`);
    }
    const cached = body.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    this.stats.push({ ms: now() - t0, inputTokens: (body.usage?.prompt_tokens ?? 0) - cached, cachedTokens: cached, outputTokens: body.usage?.completion_tokens ?? 0 });
    console.info(`[glint] ${this.name} step ${input.history.length + 1}: ${Math.round(this.stats[this.stats.length - 1].ms)} ms`, body.usage);

    const msg = body.choices?.[0]?.message;
    const text = (msg?.content ?? "").trim();
    const call = msg?.tool_calls?.find((c) => c.function?.name);
    if (call) {
      if (!TOOL_NAMES.has(call.function.name)) throw new CloudError(`The model called a tool Glint doesn't have (${call.function.name}).`);
      this.calls[input.history.length] = { id: call.id, type: "function", function: { name: call.function.name, arguments: call.function.arguments } };
      const note = firstLine(text);
      return { type: "tool", tool: call.function.name as ToolName, args: parseArgs(call.function.arguments), ...(note ? { note } : {}) };
    }
    if (!text) throw new CloudError("The model returned an empty answer.");
    return finalStep(text, input.history, speedLine(this.name, this.stats));
  }
}

/* ---------------- choosing ---------------- */

export interface BrainSettings {
  vendor: ByokProvider;
  /** Claude only: route between these [simple, standard, complex] models (Claude Auto). */
  ladder?: readonly [string, string, string];
  apiKey: string;
  model: string;
  effort?: Effort;
  /** OpenAI-compatible only. */
  baseUrl?: string;
}

export { DEFAULT_LADDER };

export const VENDOR_LABELS: Record<ByokProvider, string> = { anthropic: "Claude", openai: "OpenAI", kimi: "Kimi" };

export function cloudProvider(b: BrainSettings, fetchFn: FetchLike, context: () => Promise<AgentContext>): LlmProvider {
  const model = b.model.trim() || DEFAULT_CLOUD_MODELS[b.vendor];
  if (b.vendor === "anthropic") return new ClaudeProvider({ apiKey: b.apiKey, model, effort: b.effort, ladder: b.ladder }, fetchFn, context);
  const baseUrl = b.baseUrl?.trim() || DEFAULT_BASE_URLS[b.vendor];
  return new OpenAiCompatibleProvider({ apiKey: b.apiKey, model, baseUrl, label: VENDOR_LABELS[b.vendor] }, fetchFn, context);
}
