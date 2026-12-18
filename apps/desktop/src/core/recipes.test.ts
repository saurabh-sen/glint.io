import { describe, expect, it } from "vitest";
import type { Task, ToolCall } from "@glint/shared";
import { Orchestrator } from "./orchestrator";
import {
  LIMITS,
  RecipeBook,
  RecipeProvider,
  matchPrompt,
  normalize,
  parseMatch,
  resolveTarget,
  stepsFrom,
  targetOf,
  type Matcher,
  type Recipe,
  type RecipeStore,
} from "./recipes";
import type { LlmProvider, ProviderInput, ProviderStep, ToolExecutor } from "./types";

const ok = (tool: ToolCall["tool"], args: Record<string, unknown>, result = "ok"): ToolCall => ({ tool, args, result, ok: true, needsConfirmation: false });
const failed = (tool: ToolCall["tool"], args: Record<string, unknown>): ToolCall => ({ ...ok(tool, args, "no"), ok: false });

const BRAVE = [
  ok("open", { target: "Brave Browser" }),
  ok("key_press", { keys: "cmd+t" }),
  ok("ui_type", { text: "youtube.com" }),
  ok("key_press", { keys: "return" }),
];

const tree = (app: string, lines: string[]) => [`App: ${app} · window "w"`, `${lines.length} elements (screen points, x,y = top-left):`, ...lines, ""].join("\n");
const TREE_A = tree("Brave Browser", ['[1] Button "Back" (10,10 20×20)', '[2] Button "Reload" (40,10 20×20)', '[3] TextField "Address and search bar" value="x" (80,10 600×24) focused']);
const TREE_B = tree("Brave Browser", ['[7] Button "Menu" (0,0 9×9)', '[8] Button "Back" (10,10 20×20)', '[9] Button "Reload" (40,10 20×20)', '[10] TextField "Address and search bar" (80,10 600×24)']);

function memStore(initial: Recipe[] = []): RecipeStore & { data: Recipe[] } {
  const s = {
    data: initial,
    load: async () => s.data,
    save: async (r: Recipe[]) => void (s.data = r),
  };
  return s;
}

describe("recording", () => {
  it("saves an app task's steps", () => {
    expect(stepsFrom(BRAVE)).toEqual([
      { tool: "open", args: { target: "Brave Browser" } },
      { tool: "key_press", args: { keys: "cmd+t" } },
      { tool: "ui_type", args: { text: "youtube.com" } },
      { tool: "key_press", args: { keys: "return" } },
    ]);
  });

  it("saves clicks by what they hit, not by snapshot id, and leaves out looks and failed attempts", () => {
    const steps = stepsFrom([ok("ui_tree", {}, TREE_A), failed("ui_click", { id: 99 }), ok("ui_click", { id: 2 }), ok("ui_type", { id: 3, text: "cats\n" })]);
    expect(steps).toEqual([
      { tool: "ui_click", args: {}, target: { app: "Brave Browser", what: 'Button "Reload"', nth: 0 } },
      { tool: "ui_type", args: { text: "cats\n" }, target: { app: "Brave Browser", what: 'TextField "Address and search bar"', nth: 0 } },
    ]);
  });

  it("never saves tasks that read content, typed composed text, or did nothing", () => {
    expect(stepsFrom([ok("web_search", { query: "x" }), ...BRAVE])).toBeNull();
    expect(stepsFrom([ok("read_file", { path: "/a" })])).toBeNull();
    expect(stepsFrom([ok("ui_type", { text: "Hi Priya,\nI'll be late today. See you at 11.\nSaurabh" })])).toBeNull();
    expect(stepsFrom([ok("ui_type", { text: "x".repeat(LIMITS.maxTypedChars + 1) })])).toBeNull();
    expect(stepsFrom([ok("ui_tree", {}, TREE_A)])).toBeNull();
    expect(stepsFrom([])).toBeNull();
  });
});

describe("finding saved elements again", () => {
  it("finds the element in a new snapshot whose ids have all changed", () => {
    const t = targetOf(2, TREE_A)!;
    expect(resolveTarget(t, TREE_B)).toBe(9);
  });
  it("picks the nth of identical elements, and refuses another app or a missing element", () => {
    const two = tree("Mail", ['[1] Button "Reply" (0,0 1×1)', '[2] Button "Reply" (0,9 1×1)']);
    expect(resolveTarget(targetOf(2, two)!, tree("Mail", ['[5] Button "Reply" (0,0 1×1)', '[6] Button "Reply" (0,9 1×1)']))).toBe(6);
    expect(resolveTarget(targetOf(2, TREE_A)!, tree("Safari", ['[1] Button "Reload" (0,0 1×1)']))).toBeNull();
    expect(resolveTarget(targetOf(2, TREE_A)!, tree("Brave Browser", ['[1] Button "Back" (0,0 1×1)']))).toBeNull();
  });
});

describe("the book", () => {
  it("matches rewordings that normalise the same, and learns new wordings for the same steps", async () => {
    const book = new RecipeBook(memStore(), () => 1000, () => "r1");
    expect(normalize("Please, open YouTube in Brave!")).toBe("open youtube in brave");
    await book.record("open YouTube in Brave", stepsFrom(BRAVE)!, { headline: "Opened YouTube", result: "" });
    expect((await book.exact("please open youtube in brave."))?.id).toBe("r1");
    await book.record("youtube in brave", stepsFrom(BRAVE)!, { headline: "Opened YouTube", result: "" });
    const all = await book.list();
    expect(all).toHaveLength(1);
    expect(all[0].prompts).toEqual(["open youtube in brave", "youtube in brave"]);
  });

  it("a wording that now leads to other steps moves to the new recipe", async () => {
    let id = 0;
    const book = new RecipeBook(memStore(), () => 1000, () => `r${++id}`);
    await book.record("open my site", [{ tool: "open", args: { target: "a.com" } }], { headline: "a", result: "" });
    await book.record("open my site", [{ tool: "open", args: { target: "b.com" } }], { headline: "b", result: "" });
    expect((await book.list()).map((r) => r.id)).toEqual(["r2"]);
  });

  it("forgets recipes unused for 30 days, failing ones, and the least recently used beyond the caps", async () => {
    let t = 0;
    const store = memStore();
    let id = 0;
    const book = new RecipeBook(store, () => t, () => `r${++id}`);
    await book.record("old", [{ tool: "open", args: { target: "old.com" } }], { headline: "", result: "" });
    t = LIMITS.ttlMs + 1;
    await book.record("new", [{ tool: "open", args: { target: "new.com" } }], { headline: "", result: "" });
    expect((await book.list()).map((r) => r.prompts[0])).toEqual(["new"]);

    await book.fail("r2");
    expect(await book.list()).toHaveLength(1);
    await book.fail("r2");
    expect(await book.list()).toHaveLength(0);

    const many: Recipe[] = Array.from({ length: LIMITS.maxRecipes + 5 }, (_, i) => ({
      id: `m${i}`,
      prompts: [`p${i}`],
      steps: [{ tool: "open", args: { target: `s${i}.com` } }],
      headline: "",
      result: "",
      createdAt: t,
      lastUsedAt: t - i,
      uses: 0,
      fails: 0,
    }));
    const kept = book.prune(many);
    expect(kept).toHaveLength(LIMITS.maxRecipes);
    expect(kept[kept.length - 1].id).toBe(`m${LIMITS.maxRecipes - 1}`); // the 5 least recently used went

    const big = many.slice(0, 3).map((r) => ({ ...r, result: "x".repeat(LIMITS.maxBytes / 2) }));
    expect(book.prune(big).map((r) => r.id)).toEqual(["m0"]);
  });

  it("only asks the matcher about recipes that share most of the request's words", async () => {
    const book = new RecipeBook(memStore(), () => 1, () => "r1");
    await book.record("open brave, new tab, type youtube.com, enter", stepsFrom(BRAVE)!, { headline: "", result: "" });
    expect(await book.candidates("open YouTube in Brave")).toHaveLength(1);
    expect(await book.candidates("open Netflix in Safari")).toHaveLength(0);
    const [r] = await book.list();
    expect(matchPrompt("open YouTube in Brave", [r])).toContain('1. "open brave new tab type youtube.com enter": open Brave Browser → press cmd+t → type "youtube.com" → press return');
    expect(parseMatch("1", [r])).toBe(r);
    expect(parseMatch("0", [r])).toBeNull();
    expect(parseMatch("none", [r])).toBeNull();
  });
});

/* ---------------- replay through the real orchestrator ---------------- */

function setup(opts: { recipes?: Recipe[]; trees?: string[]; matcher?: Matcher; auto?: boolean; inner?: ProviderStep[] } = {}) {
  const store = memStore(opts.recipes ?? []);
  let n = 0;
  const book = new RecipeBook(store, () => 5000, () => `r${++n}`);
  const innerSteps = [...(opts.inner ?? [])];
  const innerSeen: ProviderInput[] = [];
  const inner: LlmProvider = {
    runtime: "byok",
    name: "model",
    next: async (input) => (innerSeen.push(input), innerSteps.shift() ?? { type: "final", headline: "Model done", story: "", result: "" }),
  };
  const trees = [...(opts.trees ?? [])];
  const ran: { tool: string; args: Record<string, unknown> }[] = [];
  const tools: ToolExecutor = {
    async run(tool, args) {
      ran.push({ tool, args });
      return { ok: true, result: tool === "ui_tree" ? (trees.shift() ?? "") : "ok" };
    },
  };
  let id = 0;
  const orch = new Orchestrator({
    resolveProvider: async () => new RecipeProvider(inner, book, opts.matcher ?? null),
    tools,
    autoApprove: () => opts.auto ?? true,
    newId: () => `t${++id}`,
  });
  const run = (prompt: string) =>
    new Promise<Task>((resolve) => {
      const off = orch.subscribe((t) => {
        if (t.prompt === prompt && ["done", "failed", "needs_input"].includes(t.status)) {
          off?.();
          resolve(t);
        }
      });
      orch.submit({ prompt });
    });
  return { store, book, ran, innerSeen, orch, run };
}

const recipe = (prompt: string, steps: Recipe["steps"], headline = "Opened YouTube in Brave"): Recipe => ({
  id: "saved",
  prompts: [normalize(prompt)],
  steps,
  headline,
  result: "YouTube is open.",
  createdAt: 1,
  lastUsedAt: 1,
  uses: 0,
  fails: 0,
});

describe("replaying saved steps", () => {
  it("records a model's app task, then replays it for the same request without the model", async () => {
    const env = setup({
      inner: [
        { type: "tool", tool: "open", args: { target: "Brave Browser" } },
        { type: "tool", tool: "key_press", args: { keys: "cmd+t" } },
        { type: "tool", tool: "ui_type", args: { text: "youtube.com" } },
        { type: "final", headline: "Opened YouTube in Brave", story: "", result: "Done." },
      ],
    });
    await env.run("Open YouTube in Brave");
    expect(env.innerSeen).toHaveLength(4);
    expect(env.store.data).toHaveLength(1);

    env.ran.length = 0;
    const t = await env.run("please open youtube in brave");
    expect(env.innerSeen).toHaveLength(4); // the model wasn't asked again
    expect(env.ran.map((r) => r.tool)).toEqual(["open", "key_press", "ui_type"]);
    expect(t.status).toBe("done");
    expect(t.headline).toBe("Opened YouTube in Brave");
    expect(t.story).toContain("no model calls");
    expect(env.store.data[0].uses).toBe(1);
  });

  it("clicks the saved element at its new id", async () => {
    const env = setup({
      recipes: [recipe("reload brave", [{ tool: "ui_click", args: {}, target: { app: "Brave Browser", what: 'Button "Reload"', nth: 0 } }], "Reloaded")],
      trees: [TREE_B],
    });
    const t = await env.run("reload brave");
    expect(env.ran).toEqual([
      { tool: "ui_tree", args: { app: "Brave Browser" } },
      { tool: "ui_click", args: { id: 9 } },
    ]);
    expect(t.headline).toBe("Reloaded");
    expect(env.innerSeen).toHaveLength(0);
  });

  it("hands over to the model, with what was done, when the saved element is gone", async () => {
    const gone = tree("Brave Browser", ['[1] Button "Back" (0,0 1×1)']);
    const env = setup({
      recipes: [recipe("reload brave", [{ tool: "open", args: { target: "Brave Browser" } }, { tool: "ui_click", args: {}, target: { app: "Brave Browser", what: 'Button "Reload"', nth: 0 } }])],
      trees: [gone, gone, gone],
      inner: [{ type: "tool", tool: "key_press", args: { keys: "cmd+r" } }],
    });
    const t = await env.run("reload brave");
    expect(env.ran.map((r) => r.tool)).toEqual(["open", "ui_tree", "ui_tree", "ui_tree", "key_press"]);
    expect(env.innerSeen[0].history.map((c) => c.tool)).toEqual(["open", "ui_tree", "ui_tree", "ui_tree"]);
    expect(t.headline).toBe("Model done");
    // The failed recipe lost this wording to the path that worked (open → ⌘R).
    expect(env.store.data.map((r) => r.steps.map((s) => s.tool))).toEqual([["open", "key_press"]]);
  }, 10_000);

  it("asks a small model only when a saved recipe is close, and replays its pick", async () => {
    const asked: string[] = [];
    const matcher: Matcher = async (req, cands) => (asked.push(req), cands[0]);
    // Without the final Return (which always stops for a confirmation), so the task runs to the end.
    const steps = stepsFrom(BRAVE.slice(0, 3))!;
    const env = setup({ recipes: [recipe("open brave, new tab, type youtube.com, enter", steps)], matcher, auto: true });
    await env.run("open Spotify");
    expect(asked).toEqual([]);
    const t = await env.run("open YouTube in Brave");
    expect(asked).toEqual(["open YouTube in Brave"]);
    expect(t.story).toContain("no model calls");
    expect(env.store.data[0].prompts).toContain("open youtube in brave"); // next time it's an exact match
  });

  it("a replayed Return still stops for confirmation, even in automatic mode", async () => {
    const env = setup({ recipes: [recipe("open youtube in brave", stepsFrom(BRAVE)!)], auto: true });
    const t = await env.run("open youtube in brave");
    expect(t.status).toBe("needs_input");
    expect(t.headline).toBe("Confirm: press return");
    expect(env.ran.map((r) => r.tool)).toEqual(["open", "key_press", "ui_type"]);
    env.orch.cancel(t.id);
  });
});
