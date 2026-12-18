import type { ToolCall, ToolName } from "@glint/shared";
import type { LlmProvider, ProviderInput, ProviderStep } from "./types";

/**
 * Saved steps ("recipes"): when a task that only drives apps (open, click, type, keys) finishes, its steps are
 * saved. The next time the same request comes in, Glint replays them without asking a model. Each step still runs
 * through the orchestrator, so confirmations, the takeover check and every safety rule apply as usual.
 *
 * Clicks are saved by what they hit (`Button "Reload" in Brave`, the nth such element), not by snapshot id, since
 * ids change with every ui_tree. If a saved target can't be found, a step fails, or the user skips one, the replay
 * stops and the model takes over with what was already done.
 */

/** Steps a recipe may contain. Anything that reads content (files, web, shell) makes a task unsuitable. */
export const REPLAYABLE: ReadonlySet<ToolName> = new Set<ToolName>(["open", "ui_tree", "ui_click", "ui_type", "key_press"]);

export const LIMITS = {
  /** A recipe is ~0.5–2 KB, so these hold a few hundred tasks and keep the file fast to load on every task. */
  maxRecipes: 200,
  maxBytes: 1_000_000,
  /** Unused this long → dropped. */
  ttlMs: 30 * 24 * 60 * 60 * 1000,
  maxSteps: 25,
  /** Longer typed text is composed content (a mail, a note): not something to replay word for word. */
  maxTypedChars: 60,
  /** Replays that fell back to the model this many times → the recipe is dropped. */
  maxFails: 2,
  /** Alternative wordings remembered per recipe. */
  maxPrompts: 10,
};

export interface Target {
  app: string | null;
  /** `Button "Reload"`: role and label as ui_tree prints them, without value or position. */
  what: string;
  /** Which of the elements with the same `what` (0 = first). */
  nth: number;
}

export interface RecipeStep {
  tool: Exclude<ToolName, "ui_tree">;
  args: Record<string, unknown>;
  target?: Target;
}

export interface Recipe {
  id: string;
  /** Normalised wordings that run this recipe; the first is the original. */
  prompts: string[];
  steps: RecipeStep[];
  headline: string;
  result: string;
  createdAt: number;
  lastUsedAt: number;
  uses: number;
  fails: number;
}

/* ---------------- matching text ---------------- */

const FILLER = /\b(please|pls|can you|could you|would you|kindly|for me|just|quickly|now|hey glint|glint)\b/g;

/** "Please, open YouTube in Brave!" → "open youtube in brave". */
export function normalize(prompt: string): string {
  return prompt
    .toLowerCase()
    .replace(FILLER, " ")
    .replace(/[^\p{L}\p{N}.:/@+\s-]/gu, " ")
    .replace(/(\S)[.]+(\s|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words that say nothing about which task it is (common verbs included: "open X" vs "open Y" differ only in X). */
const STOP = new Set(
  "a an the in on to of and then for with my me it this that into at go do new open launch start type press click hit enter tab window app www com https http".split(" "),
);
export const keywords = (s: string) => new Set(normalize(s).split(/[\s/.:]+/).filter((w) => w.length > 1 && !STOP.has(w)));

/** A recipe's searchable words: its wordings, the apps and sites it opens, the text it types. */
function recipeWords(r: Recipe): Set<string> {
  const parts = [...r.prompts, ...r.steps.map((s) => `${String(s.args.target ?? "")} ${String(s.args.text ?? "")} ${s.target?.app ?? ""}`)];
  return keywords(parts.join(" "));
}

/** One line per step, for the matcher and for people. */
export function describeStep(s: RecipeStep): string {
  switch (s.tool) {
    case "open":
      return `open ${String(s.args.target ?? "")}`;
    case "key_press":
      return `press ${String(s.args.keys ?? "")}`;
    case "ui_type":
      return `type "${String(s.args.text ?? "").replace(/\n/g, "⏎")}"${s.target ? ` into ${s.target.what}` : ""}`;
    case "ui_click":
      return `click ${s.target?.what ?? "?"}${s.target?.app ? ` in ${s.target.app}` : ""}`;
    default:
      return s.tool;
  }
}

/* ---------------- snapshots ---------------- */

interface TreeItem {
  id: number;
  what: string;
}

/** The app and the elements of a ui_tree result. */
export function parseTree(tree: string): { app: string | null; items: TreeItem[] } {
  const app = tree.match(/^App: (.+?)(?: · window|\n|$)/m)?.[1] ?? null;
  const items: TreeItem[] = [];
  for (const line of tree.split("\n")) {
    const m = line.match(/^\[(\d+)\] (.+)$/);
    if (!m) continue;
    const what = m[2]
      .replace(/ \(-?\d+,-?\d+ \d+×\d+\).*$/, "")
      .replace(/ value="[^"]*"/, "")
      .replace(/ \(password field[^)]*\)/, "")
      .trim();
    items.push({ id: Number(m[1]), what });
  }
  return { app, items };
}

/** Where element `id` sits in a snapshot, as a target that survives new ids. */
export function targetOf(id: number, tree: string): Target | null {
  const { app, items } = parseTree(tree);
  const i = items.findIndex((it) => it.id === id);
  if (i < 0) return null;
  const what = items[i].what;
  return { app, what, nth: items.slice(0, i).filter((it) => it.what === what).length };
}

/** The id `target` has in a new snapshot, or null when the app differs or the element isn't there. */
export function resolveTarget(target: Target, tree: string): number | null {
  const { app, items } = parseTree(tree);
  if (target.app && app && target.app !== app) return null;
  return items.filter((it) => it.what === target.what)[target.nth]?.id ?? null;
}

/* ---------------- recording ---------------- */

const typedOk = (text: unknown) => {
  const t = String(text ?? "");
  return t.length > 0 && t.length <= LIMITS.maxTypedChars && !t.replace(/\n$/, "").includes("\n");
};

/**
 * The replayable steps of a finished task, or null when it isn't worth saving: it read content, typed composed
 * text, had nothing to replay, or clicked something its snapshot can't describe.
 */
export function stepsFrom(history: readonly ToolCall[]): RecipeStep[] | null {
  if (history.some((c) => !REPLAYABLE.has(c.tool))) return null;
  const steps: RecipeStep[] = [];
  for (let i = 0; i < history.length; i++) {
    const c = history[i];
    if (c.tool === "ui_tree" || c.ok !== true) continue; // looks are redone on replay; failed attempts aren't part of the path
    const args = { ...c.args };
    if (c.tool === "ui_type" && !typedOk(args.text)) return null;
    let target: Target | undefined;
    if ((c.tool === "ui_click" || c.tool === "ui_type") && args.id !== undefined && args.id !== null) {
      const tree = [...history.slice(0, i)].reverse().find((h) => h.tool === "ui_tree" && h.ok && h.result)?.result;
      const t = tree ? targetOf(Number(args.id), tree) : null;
      if (!t) return null;
      target = t;
      delete args.id;
    }
    steps.push({ tool: c.tool as RecipeStep["tool"], args, ...(target ? { target } : {}) });
  }
  return steps.length > 0 && steps.length <= LIMITS.maxSteps ? steps : null;
}

/* ---------------- the book ---------------- */

export interface RecipeStore {
  load(): Promise<Recipe[] | null>;
  save(recipes: Recipe[]): Promise<void>;
}

const sameSteps = (a: RecipeStep[], b: RecipeStep[]) => JSON.stringify(a) === JSON.stringify(b);
const bytes = (rs: Recipe[]) => new TextEncoder().encode(JSON.stringify(rs)).length;

/** Saved recipes on disk. Read fresh for every task (Settings can clear them from another window). */
export class RecipeBook {
  constructor(
    private readonly store: RecipeStore,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => Math.random().toString(36).slice(2, 10),
  ) {}

  /** Live recipes: expired and failing ones dropped, newest use first, within the count and size caps. */
  prune(all: Recipe[]): Recipe[] {
    const t = this.now();
    const live = all.filter((r) => t - r.lastUsedAt < LIMITS.ttlMs && r.fails < LIMITS.maxFails).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    const kept = live.slice(0, LIMITS.maxRecipes);
    while (kept.length > 0 && bytes(kept) > LIMITS.maxBytes) kept.pop(); // least recently used go first
    return kept;
  }

  async list(): Promise<Recipe[]> {
    return this.prune((await this.store.load().catch(() => null)) ?? []);
  }

  private async update(f: (rs: Recipe[]) => Recipe[]): Promise<void> {
    await this.store.save(this.prune(f(await this.list())));
  }

  /** A recipe saved under exactly this wording (after normalising). */
  async exact(prompt: string): Promise<Recipe | null> {
    const key = normalize(prompt);
    return (await this.list()).find((r) => r.prompts.includes(key)) ?? null;
  }

  /** Recipes that share most of the request's keywords: worth asking the matcher about. */
  async candidates(prompt: string, max = 8): Promise<Recipe[]> {
    const want = keywords(prompt);
    if (want.size === 0) return [];
    return (await this.list())
      .map((r) => {
        const have = recipeWords(r);
        return { r, score: [...want].filter((w) => have.has(w)).length / want.size };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, max)
      .map((x) => x.r);
  }

  /** Save a finished task. Same steps as an existing recipe → that recipe learns this wording too. */
  async record(prompt: string, steps: RecipeStep[], final: { headline: string; result: string }): Promise<void> {
    const key = normalize(prompt);
    if (!key) return;
    const t = this.now();
    await this.update((rs) => {
      const others = rs.map((r) => (sameSteps(r.steps, steps) ? r : { ...r, prompts: r.prompts.filter((p) => p !== key) })).filter((r) => r.prompts.length > 0);
      const same = others.find((r) => sameSteps(r.steps, steps));
      if (same) {
        same.prompts = [...new Set([...same.prompts, key])].slice(0, LIMITS.maxPrompts);
        same.lastUsedAt = t;
        same.fails = 0;
        return others;
      }
      return [...others, { id: this.newId(), prompts: [key], steps, headline: final.headline, result: final.result, createdAt: t, lastUsedAt: t, uses: 0, fails: 0 }];
    });
  }

  /** A replay finished: remember the wording that led here. */
  async hit(id: string, prompt: string): Promise<void> {
    const key = normalize(prompt);
    await this.update((rs) =>
      rs.map((r) => (r.id === id ? { ...r, uses: r.uses + 1, fails: 0, lastUsedAt: this.now(), prompts: [...new Set([...r.prompts, key])].slice(0, LIMITS.maxPrompts) } : r)),
    );
  }

  async fail(id: string): Promise<void> {
    await this.update((rs) => rs.map((r) => (r.id === id ? { ...r, fails: r.fails + 1 } : r)));
  }

  async clear(): Promise<void> {
    await this.store.save([]);
  }
}

/* ---------------- matching ---------------- */

/** Picks the recipe that does exactly what the request asks, or null. Never asked when nothing is close. */
export type Matcher = (request: string, candidates: Recipe[], signal: AbortSignal) => Promise<Recipe | null>;

/** The question a small model answers to match a request to saved steps. */
export function matchPrompt(request: string, candidates: Recipe[]): string {
  const list = candidates.map((r, i) => `${i + 1}. "${r.prompts[0]}": ${r.steps.map(describeStep).join(" → ")}`).join("\n");
  return [
    `A user asked a Mac assistant: "${request}"`,
    "",
    "Saved routines (each replays exactly these steps, nothing else):",
    list,
    "",
    "Does one routine do exactly what the user asked: the same apps, the same sites and the same typed text, with nothing missing or extra?",
    "Reply with only its number, or 0 if none fits exactly.",
  ].join("\n");
}

/** The routine number in a matcher's reply (0 or junk → none). */
export function parseMatch(reply: string, candidates: Recipe[]): Recipe | null {
  const n = Number(reply.trim().match(/\d+/)?.[0] ?? 0);
  return n >= 1 && n <= candidates.length ? candidates[n - 1] : null;
}

/* ---------------- replay ---------------- */

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
  });

/** Snapshots to wait for a saved element (an app may still be opening). */
const FIND_TRIES = 3;
const FIND_WAIT_MS = 700;

interface Replay {
  recipe: Recipe;
  /** Next recipe step to emit. */
  cursor: number;
  /** History length after the steps this replay emitted. */
  emitted: number;
  /** Waiting for a ui_tree to find this step's element. */
  finding: { tries: number } | null;
}

/**
 * Wraps the real provider: replays saved steps when a request matches, records tasks that are worth saving,
 * and hands over to the model whenever a replay can't go on.
 */
export class RecipeProvider implements LlmProvider {
  readonly runtime: LlmProvider["runtime"];
  readonly name: string;
  private replay: Replay | null | undefined;
  /** Set when a replay stopped: the model finishes, and the task is saved again from what it did. */
  private fellBack = false;

  constructor(
    private readonly inner: LlmProvider,
    private readonly book: RecipeBook,
    private readonly matcher: Matcher | null,
  ) {
    this.runtime = inner.runtime;
    this.name = inner.name;
  }

  private async lookup(input: ProviderInput, signal: AbortSignal): Promise<Replay | null> {
    if (input.history.length > 0 || input.selectedText || input.attachments.length > 0) return null;
    let recipe = await this.book.exact(input.prompt).catch(() => null);
    if (!recipe && this.matcher) {
      const near = await this.book.candidates(input.prompt).catch(() => []);
      if (near.length > 0) recipe = await this.matcher(input.prompt, near, signal).catch(() => null);
    }
    if (recipe) console.info(`[glint] replaying saved steps "${recipe.prompts[0]}" for "${input.prompt}"`);
    return recipe ? { recipe, cursor: 0, emitted: 0, finding: null } : null;
  }

  /** The next replayed step, or null when the replay can't go on. */
  private async step(r: Replay, input: ProviderInput, signal: AbortSignal): Promise<ProviderStep | null> {
    const h = input.history;
    if (h.length !== r.emitted) return null; // something else ran in between
    const last = h[h.length - 1];
    if (last && last.ok !== true) return null; // failed or skipped by the user

    const at = r.recipe.steps[r.cursor];
    if (r.finding && at?.target) {
      const id = resolveTarget(at.target, last?.result ?? "");
      if (id === null) {
        if (r.finding.tries >= FIND_TRIES) return null;
        r.finding.tries++;
        await sleep(FIND_WAIT_MS, signal);
        r.emitted++;
        return { type: "tool", tool: "ui_tree", args: at.target.app ? { app: at.target.app } : {}, note: "Looking for the saved element again" };
      }
      r.finding = null;
      r.cursor++;
      r.emitted++;
      return { type: "tool", tool: at.tool, args: { ...at.args, id }, note: `Saved step ${r.cursor}/${r.recipe.steps.length}` };
    }
    if (!at) {
      await this.book.hit(r.recipe.id, input.prompt).catch(() => {});
      const n = r.recipe.steps.length;
      return {
        type: "final",
        headline: r.recipe.headline,
        story: `Replayed ${n} saved step${n === 1 ? "" : "s"} from an earlier task; no model calls.`,
        result: r.recipe.result,
      };
    }
    r.emitted++;
    if (at.target) {
      r.finding = { tries: 1 };
      return { type: "tool", tool: "ui_tree", args: at.target.app ? { app: at.target.app } : {}, note: `Finding ${at.target.what}` };
    }
    r.cursor++;
    return { type: "tool", tool: at.tool, args: at.args, note: `Saved step ${r.cursor}/${r.recipe.steps.length}` };
  }

  async next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep> {
    if (this.replay === undefined) this.replay = await this.lookup(input, signal);
    if (this.replay && !this.fellBack) {
      const s = await this.step(this.replay, input, signal);
      if (s) return s;
      this.fellBack = true;
      console.info(`[glint] saved steps stopped at step ${this.replay.cursor + 1}; the model takes over`);
      await this.book.fail(this.replay.recipe.id).catch(() => {});
    }
    const s = await this.inner.next(input, signal);
    if (s.type === "final") {
      const steps = stepsFrom(input.history);
      if (steps) await this.book.record(input.prompt, steps, s).catch(() => {});
    }
    return s;
  }
}
