import type { ByokProvider, Plan, ToolCall } from "@glint/shared";
import type { LlmProvider, ProviderInput, ProviderStep } from "./types";

/**
 * Placeholder providers. Both share one deterministic "script" engine so behaviour is predictable in tests
 * and demos. Real ones later: llama.cpp sidecar (local) and Anthropic / OpenAI / Kimi (BYOK).
 *
 * Canned prompts:
 *  - "find <name>" / "find file <name>"   → find_file
 *  - "open <url | app | file>"            → open (files: find_file then open)
 *  - "rename <name> to <new name>"        → find_file → rename_move (needs confirmation)
 *  - "where do I click ..." / "how do I"  → point_at (show, don't act)
 *  - "read <name>"                        → find_file → read_file
 *  - "organise / clean up my ..."         → 4 tool calls → Too complex for beta
 *  - "slow ..."                           → waits 20 s → hits the 15 s timeout
 *  - anything else                        → a short canned answer
 */

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("aborted"));
    });
  });

interface Found {
  path: string;
  name: string;
}
const parseFound = (c: ToolCall | undefined): Found[] => {
  if (!c?.ok || !c.result) return [];
  try {
    const v = JSON.parse(c.result) as unknown;
    return Array.isArray(v) ? (v as Found[]) : [];
  } catch {
    return [];
  }
};

const clean = (s: string) => s.trim().replace(/^["'“]|["'”]$/g, "").trim();
const FILE_EXT = /\.(pdf|txt|md|rtf|docx?|xlsx?|pptx?|key|pages|numbers|csv|json|png|jpe?g|gif|heic|svg|zip|dmg|mov|mp4|mp3|wav)$/i;
const isUrl = (s: string) => /^(https?:\/\/|mailto:)/i.test(s) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(s);

/** Pure: decide the next step from the prompt and the history so far. */
export function scriptedStep(input: ProviderInput): ProviderStep {
  const p = input.prompt.trim();
  const h = input.history;
  const last = h[h.length - 1];
  let m: RegExpMatchArray | null;

  if ((m = p.match(/^rename\s+(.+?)\s+to\s+(.+)$/i))) {
    const from = clean(m[1]);
    const to = clean(m[2]);
    if (h.length === 0) return { type: "tool", tool: "find_file", args: { query: from } };
    const found = parseFound(h[0]);
    if (h.length === 1) {
      if (found.length === 0)
        return final(`No "${from}" in your folders`, `I searched your allowed folders for "${from}" and found nothing.`, "Nothing renamed.");
      return { type: "tool", tool: "rename_move", args: { from: found[0].path, to } };
    }
    if (last.ok) return final(`Renamed to ${to}`, `I found ${found[0].name} and renamed it after you confirmed.`, last.result ?? "");
    return final("Rename not done", `I found ${found[0]?.name ?? from} but did not rename it.`, last.result ?? "Nothing changed.");
  }

  if ((m = p.match(/^open\s+(.+)$/i))) {
    const target = clean(m[1]);
    const looksLikeFile = FILE_EXT.test(target) && !/^(https?:|mailto:)/i.test(target);
    if (!looksLikeFile) {
      if (h.length === 0) {
        const t = isUrl(target) && !/^(https?:|mailto:)/i.test(target) ? `https://${target}` : target;
        return { type: "tool", tool: "open", args: { target: t } };
      }
      return last.ok ? final(`Opened ${target}`, `I opened ${target} for you.`, last.result ?? "") : final(`Couldn't open ${target}`, "The open request was refused or failed.", last.result ?? "");
    }
    if (h.length === 0) return { type: "tool", tool: "find_file", args: { query: target } };
    const found = parseFound(h[0]);
    if (h.length === 1) {
      if (found.length === 0) return final(`No "${target}" found`, `I searched your allowed folders for "${target}".`, "Nothing opened.");
      return { type: "tool", tool: "open", args: { target: found[0].path } };
    }
    return last.ok ? final(`Opened ${found[0].name}`, `I found ${found[0].name} and opened it.`, found[0].path) : final(`Couldn't open ${target}`, "Opening failed.", last.result ?? "");
  }

  if ((m = p.match(/^read\s+(.+)$/i))) {
    const name = clean(m[1]);
    if (h.length === 0) return { type: "tool", tool: "find_file", args: { query: name } };
    const found = parseFound(h[0]);
    if (h.length === 1) {
      if (found.length === 0) return final(`No "${name}" found`, `I searched your allowed folders for "${name}".`, "Nothing read.");
      return { type: "tool", tool: "read_file", args: { path: found[0].path } };
    }
    return last.ok
      ? final(`Read ${found[0].name}`, `I read ${found[0].name}. Here is the start of it.`, (last.result ?? "").slice(0, 600))
      : final(`Couldn't read ${name}`, "Reading failed.", last.result ?? "");
  }

  if ((m = p.match(/^find(?:\s+(?:the\s+)?file)?\s+(.+)$/i))) {
    const q = clean(m[1]);
    if (h.length === 0) return { type: "tool", tool: "find_file", args: { query: q } };
    const found = parseFound(h[0]);
    if (!h[0].ok) return final(`Couldn't search for ${q}`, "The search failed.", h[0].result ?? "");
    if (found.length === 0) return final(`No "${q}" found`, `I searched your allowed folders for "${q}".`, "No matches.");
    return final(
      found.length === 1 ? `Found ${found[0].name}` : `Found ${found.length} matches for "${q}"`,
      `I searched your allowed folders for "${q}".`,
      found.map((f) => f.path).join("\n"),
    );
  }

  if (/^(where do i click|where should i click|how do i)\b/i.test(p)) {
    if (h.length === 0) return { type: "tool", tool: "point_at", args: { x: 640, y: 400, label: "Here" } };
    return final("Look where I'm pointing", "I pointed at the spot on screen. You do the click.", last.result ?? "");
  }

  if (/\b(organi[sz]e|clean up|tidy)\b/i.test(p)) {
    // Deliberately needs more than MAX_TOOL_CALLS: the orchestrator must stop it.
    const queries = ["pdf", "png", "zip", "dmg", "docx"];
    return { type: "tool", tool: "find_file", args: { query: queries[h.length % queries.length] } };
  }

  const ctx = input.selectedText ? ` about "${input.selectedText.slice(0, 60)}"` : "";
  return final(
    "Here's a quick answer",
    `You asked${ctx}: ${p.slice(0, 120)}`,
    "Beta handles simple tasks: find, open, rename, read a small file, or point at where to click.",
  );
}

const final = (headline: string, story: string, result: string): ProviderStep => ({ type: "final", headline, story, result });

export interface MockOptions {
  /** Simulated thinking time per step (ms). */
  latencyMs?: number;
  /** Delay used by the "slow" canned prompt (ms). */
  slowMs?: number;
}

abstract class ScriptedProvider implements LlmProvider {
  abstract readonly runtime: "local" | "byok";
  abstract readonly name: string;
  constructor(protected readonly opts: MockOptions = {}) {}

  protected async ready(): Promise<void> {}

  async next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep> {
    await this.ready();
    const slow = /^slow\b/i.test(input.prompt.trim());
    await sleep(slow ? (this.opts.slowMs ?? 20_000) : (this.opts.latencyMs ?? 0), signal);
    return scriptedStep(input);
  }
}

/** Placeholder for the llama.cpp sidecar. */
export class MockLocalProvider extends ScriptedProvider {
  readonly runtime = "local" as const;
  readonly name = "On-device (mock)";
}

/** Placeholder for Anthropic / OpenAI / Kimi. Never touches the network; requires a key to be present. */
export class MockByokProvider extends ScriptedProvider {
  readonly runtime = "byok" as const;
  readonly name: string;
  constructor(
    private readonly vendor: ByokProvider,
    private readonly getKey: () => Promise<string | null>,
    opts: MockOptions = {},
  ) {
    super(opts);
    this.name = `${vendor} (mock)`;
  }
  protected override async ready(): Promise<void> {
    const key = await this.getKey();
    if (!key) throw new Error(`No ${this.vendor} API key saved. Add one in Settings.`);
  }
}

export class NoPlanError extends Error {
  constructor() {
    super("Choose a plan first (Settings → Plan).");
  }
}

/** Router: picks the provider from the user's plan. */
export function pickProvider(plan: Plan, providers: { local: LlmProvider; byok: LlmProvider }): LlmProvider {
  if (plan === "on_device") return providers.local;
  if (plan === "byok") return providers.byok;
  throw new NoPlanError();
}
