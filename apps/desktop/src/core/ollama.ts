import { ToolName, type ToolCall } from "@glint/shared";
import type { FetchLike } from "./apiClient";
import { CONTEXT_GUIDE, buildUserMessage } from "./context";
import { GENUI_GUIDE, splitUi } from "./genui";
import type { LlmProvider, PriorTurn, ProviderInput, ProviderStep } from "./types";

/**
 * On-device agent on a local Ollama server (`/api/chat` with native tool calling, no streaming).
 * The provider is stateless: every step rebuilds the conversation from the task (prompt + tool calls so far),
 * so the orchestrator stays the single owner of the loop, the guardrails and the confirmations.
 */

export const DEFAULT_OLLAMA_URL = "http://localhost:11434";
export const DEFAULT_OLLAMA_MODEL = "qwen3:8b";

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  /** Context window. Ollama's default is small, and overflowing it silently drops the system prompt. */
  numCtx?: number;
  keepAlive?: string;
  temperature?: number;
  /**
   * Let thinking models (qwen3, deepseek-r1) reason before every step. Much slower: on an M-series Mac qwen3:8b
   * spends ~30 s thinking per step vs ~4 s without, for the same tool call on simple tasks. Off by default.
   */
  think?: boolean;
}

/** What the model is told about the Mac it works on. */
export interface AgentContext {
  home: string;
  folders: string[];
  now?: Date;
}

/** Characters of each tool result sent back to the model (the task keeps more). */
export const MODEL_RESULT_CHARS = 12_000;
const MAX_REPAIRS = 2;
export const ESCALATE_TOOL = "escalate_to_cloud";

type JsonSchema = Record<string, unknown>;
interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: JsonSchema };
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required });
const str = (description: string): JsonSchema => ({ type: "string", description });
const int = (description: string): JsonSchema => ({ type: "integer", description });
const bool = (description: string): JsonSchema => ({ type: "boolean", description });
const fn = (name: string, description: string, parameters: JsonSchema): ToolSpec => ({ type: "function", function: { name, description, parameters } });

export const TOOL_SPECS: ToolSpec[] = [
  fn("list_dir", "List the entries of one folder (folders first, with file sizes).", obj({ path: str("Absolute folder path, ~ allowed.") }, ["path"])),
  fn(
    "glob",
    "Find files by glob pattern, e.g. `*.pdf` (any depth, by name) or `src/**/*.ts` (relative to path). Skips node_modules, .git, build output.",
    obj({ pattern: str("Glob pattern."), path: str("Folder to search in. Omit to search every allowed folder.") }, ["pattern"]),
  ),
  fn(
    "grep",
    "Search file contents with a regular expression. Returns `path:line: text` lines.",
    obj(
      {
        pattern: str("Regular expression (Rust syntax)."),
        path: str("File or folder to search. Omit to search every allowed folder."),
        include: str("Only files whose name matches this glob, e.g. `*.md`."),
        ignore_case: bool("Case-insensitive match."),
      },
      ["pattern"],
    ),
  ),
  fn("find_file", "Find files or folders whose name contains some text (case-insensitive, shallow).", obj({ query: str("Part of the name.") }, ["query"])),
  fn(
    "read_file",
    "Read a text file with line numbers. Large files: read a range with offset and limit.",
    obj({ path: str("Absolute file path, ~ allowed."), offset: int("First line to read, 1-based."), limit: int("Number of lines (max 2000).") }, ["path"]),
  ),
  fn(
    "write_file",
    "Create a file or replace its whole content. Missing folders are created. Prefer edit_file for changes to an existing file. The user confirms first.",
    obj({ path: str("Absolute file path, ~ allowed."), content: str("The full new content.") }, ["path", "content"]),
  ),
  fn(
    "edit_file",
    "Replace an exact piece of text in a file. Read the file first and copy old_string exactly (without the line-number prefix). old_string must be unique unless replace_all. The user confirms first.",
    obj(
      {
        path: str("Absolute file path, ~ allowed."),
        old_string: str("Exact text to replace."),
        new_string: str("Replacement text."),
        replace_all: bool("Replace every occurrence."),
      },
      ["path", "old_string", "new_string"],
    ),
  ),
  fn(
    "rename_move",
    "Rename or move a file or folder. Never overwrites. A bare name renames in place. The user confirms first.",
    obj({ from: str("Absolute path of the existing entry."), to: str("New name, or absolute destination path.") }, ["from", "to"]),
  ),
  fn(
    "bash",
    "Run a shell command (zsh on macOS) and get exit code, stdout and stderr. Use it for git, builds, tests, package managers, scripts, counting, converting files and anything the other tools can't do. Read-only commands run directly; others wait for the user to confirm. No interactive programs, no sudo.",
    obj(
      {
        command: str("The command line."),
        cwd: str("Working folder, only needed when the command uses relative paths. Must be inside an allowed folder. Usually leave it out."),
        timeout_ms: int("Timeout in milliseconds, default 120000, max 600000."),
      },
      ["command"],
    ),
  ),
  fn(
    "open",
    "Open a URL (http, https, mailto), an app by name (e.g. `Notes`), or a file or folder in its default app.",
    obj({ target: str("URL, app name or absolute path.") }, ["target"]),
  ),
  fn(
    "point_at",
    "Point at a spot on screen to show the user where to click (you never click yourself).",
    obj({ x: int("Screen x in points."), y: int("Screen y in points."), label: str("Short label.") }, ["x", "y", "label"]),
  ),
  fn(
    "web_search",
    "Search the web (DuckDuckGo) for current or factual information you don't reliably know: prices, news, rates, weather, docs, recent events. Returns titles, URLs and snippets; read a page with web_fetch when the snippet isn't enough.",
    obj({ query: str("Search query, as you would type it into a search engine.") }, ["query"]),
  ),
  fn(
    "web_fetch",
    "Read a public web page as plain text. Use it on URLs from web_search results when the snippets aren't enough.",
    obj({ url: str("Full http(s) URL.") }, ["url"]),
  ),
  fn(
    "ask_permission",
    "Ask the user to grant Glint a macOS permission when a step failed because of it: 'Operation not permitted' on protected folders → full_disk_access; 'Not authorized to send Apple events' (-1743) → automation; reading other apps' UI → accessibility. The user opens Settings, allows it, and you retry.",
    obj(
      {
        pane: { type: "string", enum: ["full_disk_access", "automation", "accessibility", "screen_recording"], description: "Which permission." },
        reason: str("One short sentence the user sees: what you're trying to do."),
      },
      ["pane", "reason"],
    ),
  ),
  fn(
    "ui_tree",
    "See an app's front window as a numbered list of its elements (buttons, fields, menus, text, with positions). Call it before acting on an app and again after every action: ids change with each call.",
    obj({ app: str("App name, e.g. `Mail` or `Safari`. Omit for the app the user was in.") }),
  ),
  fn(
    "ui_click",
    "Click (press) element [id] from the latest ui_tree. The user confirms first.",
    obj({ id: int("Element id from the latest ui_tree.") }, ["id"]),
  ),
  fn(
    "ui_type",
    "Type text into element [id] from the latest ui_tree (or, without id, into whatever is focused). A newline presses Return. Never for passwords. The user confirms first.",
    obj(
      {
        text: str("The text to type."),
        id: int("Element id of the field to type into."),
        replace: bool("Replace the field's current text instead of adding to it."),
      },
      ["text"],
    ),
  ),
  fn(
    "key_press",
    "Press one key or shortcut in the app, e.g. `cmd+t`, `cmd+shift+n`, `return`, `escape`, `down`, `page_down`, `tab`. One combination per call. The user confirms first.",
    obj({ keys: str("The key combination.") }, ["keys"]),
  ),
  fn(
    ESCALATE_TOOL,
    "Hand the task to a stronger cloud model. Use ONLY when the task truly needs something you lack: understanding images, or reasoning far beyond you. For current information use web_search instead. Never escalate file, folder or shell work; do that yourself with the tools.",
    obj({ reason: str("One sentence: why you can't do it locally.") }, ["reason"]),
  ),
];

export const TOOL_NAMES = new Set<string>(ToolName.options);

/** `cloud`: the prompt for a hosted model, which has no stronger model to hand work to. */
export function systemPrompt(ctx: AgentContext, opts: { cloud?: boolean } = {}): string {
  const now = ctx.now ?? new Date();
  const folders = ctx.folders.length ? ctx.folders.map((f) => `- ${f}`).join("\n") : "- (none yet: ask the user to add one in Settings)";
  return [
    "You are Glint, an assistant that works directly on the user's Mac. You act through tools; you do not just give instructions.",
    "",
    `Home folder: ${ctx.home}`,
    "Allowed folders (every file tool and shell working folder must be inside one):",
    folders,
    `Today: ${now.toISOString().slice(0, 10)}. OS: macOS (zsh, BSD userland: use \`sed -i ''\`, \`stat -f\`).`,
    "",
    "How to work:",
    "- Do the task yourself, step by step, with the tools. Look before you change: list, glob, grep or read first.",
    "- Use absolute paths. Prefer the file tools over shell equivalents (read_file over cat, edit_file over sed, glob over find).",
    "- For a change to an existing file use edit_file with old_string copied exactly from read_file output (without the line numbers).",
    "- Use bash for git, builds, tests, installs, scripts and system questions. Keep commands non-interactive. Use absolute paths and leave cwd out.",
    "- Be quick: use the fewest steps. Answer as soon as you have what the user asked for.",
    "- If a tool fails, read the error and try a different approach. Do not repeat the same failing call.",
    "- Never invent file contents or command output. If you can't do something, say so.",
    "- To open an app, website, file or folder, call the open tool (apps by name, e.g. Calendar). Never say you opened, ran, created or changed anything unless a tool call in this conversation did it.",
    "- macOS actions go through bash with osascript, e.g. empty the Trash: osascript -e 'tell application \"Finder\" to empty trash'. Don't refuse system tasks or hand them back as manual steps: try them.",
    "- If a step fails for lack of a macOS permission, call ask_permission with the right pane, then retry the step once the user has allowed it.",
    "- To do something inside an app (click, fill a form, send, navigate), drive it: open it if needed, call ui_tree, act on an element by its [id] with ui_click / ui_type / key_press, then call ui_tree again to check the result before the next action. Prefer keyboard shortcuts you know (cmd+n, cmd+f, cmd+l) when they save steps.",
    "- If the user asks you to write or fill in something without saying exactly what, write something short and fitting yourself (e.g. a friendly test line) instead of asking. Asking is for things you can't sensibly choose.",
    "- When driving apps: never type passwords, payment or card details (ask the user). Before anything that sends, buys, deletes or posts, make sure it is what the user asked for. If a tool says the user took over, stop and say so.",
    `- ${CONTEXT_GUIDE}`,
    "- For anything current (prices, rates, news, weather, today's facts), search with web_search, read a page with web_fetch if needed, and answer with the number or fact plus its source and date. Never guess current values.",
    ...(opts.cloud ? [] : [`- Only call ${ESCALATE_TOOL} for images or reasoning far beyond you. File, shell and web work always stays with you.`]),
    "",
    "- This is a chat: earlier messages are earlier turns. Use them for follow-ups (\"and in euros?\", \"delete those\").",
    "",
    "When finished, reply without a tool call. First line: a headline of at most 8 words saying what happened. Then a short, plain answer with the useful details (paths, numbers, what changed). Markdown is fine.",
    GENUI_GUIDE,
  ].join("\n");
}

/* ---------------- message building ---------------- */

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n… ${s.length - n} more characters cut` : s);

export function userMessage(input: ProviderInput): string {
  return buildUserMessage({
    prompt: input.prompt,
    selectedText: input.selectedText ? cut(input.selectedText, 8000) : null,
    selectedFrom: input.selectedFrom,
    frontApp: input.frontApp,
    attachments: input.attachments,
  });
}

/** A tool call's result as the model reads it. */
export const resultText = (c: ToolCall): string =>
  c.ok === false ? `ERROR: ${c.result ?? "failed"}` : c.ok === null ? "(no result)" : c.result?.trim() ? cut(c.result, MODEL_RESULT_CHARS) : "(no output)";

function toolMessages(c: ToolCall): ChatMessage[] {
  const result = resultText(c);
  return [
    { role: "assistant", content: "", tool_calls: [{ function: { name: c.tool, arguments: c.args } }] },
    { role: "tool", tool_name: c.tool, content: result },
  ];
}

/** An earlier chat turn: the request as the user sent it, the answer as Glint gave it (tool calls left out). */
const priorMessages = (t: PriorTurn): ChatMessage[] => [
  { role: "user", content: buildUserMessage({ prompt: t.prompt }) },
  { role: "assistant", content: t.answer },
];

/** What replaces an older ui_tree result: its ids are dead anyway, and screens are long. */
export const OLD_SNAPSHOT = "(older snapshot removed; its ids no longer work. Use the latest ui_tree.)";

/** Every ui_tree result but the latest one, stubbed: a task that drives an app reads many long snapshots. */
export function trimSnapshots(history: ToolCall[]): ToolCall[] {
  const last = history.map((c) => c.tool).lastIndexOf("ui_tree");
  return history.map((c, i) => (c.tool === "ui_tree" && i < last && c.ok ? { ...c, result: OLD_SNAPSHOT } : c));
}

export function buildMessages(input: ProviderInput, ctx: AgentContext): ChatMessage[] {
  return [
    { role: "system", content: systemPrompt(ctx) },
    ...(input.prior ?? []).flatMap(priorMessages),
    { role: "user", content: userMessage(input) },
    ...trimSnapshots(input.history).flatMap(toolMessages),
  ];
}

/* ---------------- response parsing ---------------- */

/** Remove reasoning blocks some models (qwen3, deepseek-r1) put in the content. */
export const stripThinking = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*?<\/think>/i, "").trim();

interface RawCall {
  name: string;
  args: Record<string, unknown>;
}

const asArgs = (v: unknown): Record<string, unknown> => {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  if (typeof v === "string") {
    try {
      return asArgs(JSON.parse(v));
    } catch {
      return {};
    }
  }
  return {};
};

/** Small models sometimes write the call as JSON in the text instead of using tool_calls. */
export function parseTextToolCall(content: string): RawCall | null {
  const t = content.trim();
  const inner =
    t.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i)?.[1] ?? t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? (t.startsWith("{") ? t : null);
  if (!inner) return null;
  try {
    const v = JSON.parse(inner) as Record<string, unknown>;
    const f = (v.function as Record<string, unknown> | undefined) ?? v;
    const name = f.name ?? f.tool;
    if (typeof name !== "string") return null;
    return { name, args: asArgs(f.arguments ?? f.parameters ?? f.args ?? {}) };
  } catch {
    return null;
  }
}

/** First line → notch headline (≤ 80 chars); the rest → result. */
export function splitFinal(content: string): { headline: string; result: string } {
  const text = content.trim().replace(/^(answer|result):\s*/i, "");
  const lines = text.split("\n");
  const first = lines[0]
    .replace(/^#+\s*/, "")
    .replace(/^\*\*(.*)\*\*$/, "$1")
    .replace(/^(headline|answer|result|summary):\s*/i, "")
    .trim();
  const rest = lines.slice(1).join("\n").trim();
  // The notch shows plain text, so drop markdown emphasis from the headline.
  const plain = (h: string) => h.replace(/\*\*|__|`/g, "");
  if (first && first.length <= 80 && rest) return { headline: plain(first), result: rest };
  const sentence = text.match(/^(.{1,80}?[.!?])(\s|$)/)?.[1];
  const headline = sentence ?? (text.length > 80 ? `${text.slice(0, 77)}…` : text);
  return { headline: plain(headline) || "Done", result: text };
}

export function story(history: ToolCall[]): string {
  if (history.length === 0) return "Answered directly, no tools needed.";
  const counts = new Map<string, number>();
  for (const c of history) counts.set(c.tool, (counts.get(c.tool) ?? 0) + 1);
  const failed = history.filter((c) => c.ok === false).length;
  const used = [...counts].map(([t, n]) => (n > 1 ? `${t} ×${n}` : t)).join(", ");
  return `${history.length} step${history.length === 1 ? "" : "s"} on this Mac: ${used}${failed ? ` (${failed} failed)` : ""}.`;
}

/* ---------------- HTTP ---------------- */

export class OllamaError extends Error {}

async function call<T>(fetchFn: FetchLike, url: string, init: RequestInit, baseUrl: string): Promise<T> {
  let res: Response;
  try {
    res = await fetchFn(url, init);
  } catch (e) {
    if ((e as Error)?.name === "AbortError" || init.signal?.aborted) throw e;
    throw new OllamaError(`Ollama isn't reachable at ${baseUrl}. Open the Ollama app or run \`ollama serve\`.`);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = (body as { error?: string } | null)?.error ?? (text.slice(0, 200) || `HTTP ${res.status}`);
    throw new OllamaError(`Ollama: ${msg}`);
  }
  return body as T;
}

interface ChatResponse {
  message?: { role: string; content?: string; thinking?: string; tool_calls?: { function?: { name?: string; arguments?: unknown } }[] };
  done?: boolean;
}

export interface OllamaModel {
  name: string;
  size: number;
  parameterSize?: string;
}

export async function listModels(fetchFn: FetchLike, baseUrl: string, signal?: AbortSignal): Promise<OllamaModel[]> {
  const r = await call<{ models?: { name: string; size: number; details?: { parameter_size?: string } }[] }>(
    fetchFn,
    `${trimSlash(baseUrl)}/api/tags`,
    { method: "GET", signal },
    baseUrl,
  );
  return (r?.models ?? []).map((m) => ({ name: m.name, size: m.size, parameterSize: m.details?.parameter_size }));
}

/** Capabilities reported by `/api/show` (e.g. "completion", "tools", "thinking"); empty if unknown. */
export async function modelCapabilities(fetchFn: FetchLike, baseUrl: string, model: string): Promise<string[]> {
  const r = await call<{ capabilities?: string[] }>(
    fetchFn,
    `${trimSlash(baseUrl)}/api/show`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) },
    baseUrl,
  );
  return r?.capabilities ?? [];
}

const trimSlash = (u: string) => u.replace(/\/+$/, "");

/* ---------------- provider ---------------- */

/** Models that rejected the `think` flag ("does not support thinking"); we stop sending it to them. */
const NO_THINK_FLAG = new Set<string>();

export class OllamaProvider implements LlmProvider {
  readonly runtime = "local" as const;
  readonly name: string;

  constructor(
    private readonly cfg: OllamaConfig,
    private readonly fetchFn: FetchLike,
    private readonly context: () => Promise<AgentContext>,
  ) {
    this.name = `Ollama · ${cfg.model}`;
  }

  async next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep> {
    const messages = buildMessages(input, await this.context());
    for (let attempt = 0; ; attempt++) {
      const r = await this.chat(messages, signal);
      const msg = r?.message ?? { role: "assistant", content: "" };
      const content = stripThinking(msg.content ?? "");
      const native = (msg.tool_calls ?? []).find((c) => c.function?.name);
      const raw: RawCall | null = native ? { name: native.function!.name!, args: asArgs(native.function!.arguments) } : parseTextToolCall(content);

      if (raw) {
        if (raw.name === ESCALATE_TOOL) return { type: "escalate", reason: String(raw.args.reason ?? "The local model asked for a stronger model.") };
        if (TOOL_NAMES.has(raw.name)) {
          const note = native ? content.split("\n")[0]?.trim().slice(0, 120) : undefined;
          return { type: "tool", tool: raw.name as ToolName, args: raw.args, ...(note ? { note } : {}) };
        }
        if (attempt >= MAX_REPAIRS) throw new OllamaError(`The model kept calling a tool that doesn't exist (${raw.name}).`);
        messages.push(
          { role: "assistant", content: "", tool_calls: [{ function: { name: raw.name, arguments: raw.args } }] },
          { role: "tool", tool_name: raw.name, content: `ERROR: there is no tool named "${raw.name}". Available: ${[...TOOL_NAMES].join(", ")}.` },
        );
        continue;
      }

      if (content) {
        // The ```ui block (if any) stays at the end of the result, untouched by the headline split.
        const { text, ui } = splitUi(content);
        const { headline, result } = text ? splitFinal(text) : { headline: "Here you go", result: "" };
        return { type: "final", headline, story: story(input.history), result: ui ? `${result}\n\n\`\`\`ui\n${ui}\n\`\`\`` : result };
      }
      if (attempt >= MAX_REPAIRS) throw new OllamaError("The model returned an empty answer.");
      messages.push({ role: "user", content: "Your reply was empty. Either call a tool or give the final answer." });
    }
  }

  /**
   * Get ready while the user types: send the same request a task starts with (same options, system prompt and
   * tools), generating one token. Ollama loads the model with the right context size and caches the long shared
   * prefix, so the first real step only processes the user's words. A warm-up with different options (e.g. a bare
   * /api/generate) makes Ollama reload the model at another context size and throws that cache away.
   */
  async warm(): Promise<void> {
    const system = buildMessages({ prompt: "", selectedText: null, attachments: [], history: [] }, await this.context())[0];
    await this.post([system], undefined, !NO_THINK_FLAG.has(this.cfg.model), { num_predict: 1 }).catch(() => {});
  }

  private async chat(messages: ChatMessage[], signal: AbortSignal): Promise<ChatResponse> {
    try {
      return await this.post(messages, signal, !NO_THINK_FLAG.has(this.cfg.model));
    } catch (e) {
      if (!(e instanceof OllamaError) || !/does not support thinking/i.test(e.message)) throw e;
      NO_THINK_FLAG.add(this.cfg.model);
      return this.post(messages, signal, false);
    }
  }

  private post(messages: ChatMessage[], signal: AbortSignal | undefined, sendThink: boolean, extra: Record<string, number> = {}): Promise<ChatResponse> {
    const body = {
      model: this.cfg.model,
      ...(sendThink ? { think: this.cfg.think ?? false } : {}),
      messages,
      tools: TOOL_SPECS,
      stream: false,
      keep_alive: this.cfg.keepAlive ?? "30m",
      options: { num_ctx: this.cfg.numCtx ?? 16_384, temperature: this.cfg.temperature ?? 0.2, ...extra },
    };
    return call<ChatResponse>(
      this.fetchFn,
      `${trimSlash(this.cfg.baseUrl)}/api/chat`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal },
      this.cfg.baseUrl,
    ).catch((e: unknown) => {
      if (e instanceof OllamaError && /not found/i.test(e.message)) throw new OllamaError(`Model ${this.cfg.model} isn't installed. Run: ollama pull ${this.cfg.model}`);
      throw e;
    });
  }
}

/**
 * The "else" route for work the local model can't do (it called `escalate_to_cloud`).
 * TODO(cloud-diversion): replace with a real provider (Anthropic / OpenAI / Kimi via the user's key, or Glint's
 * hosted model), speaking the same ProviderStep protocol. Tool calls it makes still run on the Mac through the
 * orchestrator, so file system and shell work stays local either way.
 */
export class CloudDiversionProvider implements LlmProvider {
  readonly runtime = "byok" as const;
  readonly name = "Cloud (not connected)";
  constructor(private readonly reason: string) {}

  async next(): Promise<ProviderStep> {
    return {
      type: "final",
      headline: "Needs a cloud model (coming soon)",
      story: `The on-device model handed this off: ${this.reason}`,
      result: "Cloud models aren't connected yet, so nothing more was done. Anything the local model already did is listed in the steps.",
    };
  }
}
