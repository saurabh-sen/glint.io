import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_TOOL_CALLS,
  TASK_TIMEOUT_MS,
  TOO_COMPLEX_HEADLINE,
  type Task,
  type ToolCall,
  type ToolName,
} from "@glint/shared";
import { alwaysAsk, describeConfirmation, needsConfirmation } from "./permissions";
import type { LlmProvider, PriorTurn, ToolExecutor } from "./types";

export { TOO_COMPLEX_HEADLINE };

/** Tool output kept on the task (and fed back to the model). Rust caps most tools well below this. */
export const MAX_TOOL_RESULT_CHARS = 20_000;

export interface SubmitInput {
  prompt: string;
  selectedText?: string | null;
  /** App the selected text came from. */
  selectedFrom?: string | null;
  /** App the user was in when they opened Glint. */
  frontApp?: string | null;
  attachments?: { name: string; bytes: number }[];
  /** Task id chosen by the caller (the pill tracks its turns by it). */
  id?: string;
  /** The chat this is a turn of, and its earlier turns (sent to the model as context). */
  chatId?: string | null;
  prior?: PriorTurn[];
}

/** Earlier turns sent with a follow-up: the latest few, each answer clipped. */
export const MAX_PRIOR_TURNS = 6;
export const MAX_PRIOR_ANSWER_CHARS = 3_000;

export interface OrchestratorDeps {
  /** Resolved per task so plan changes apply immediately. May throw (no plan, trial expired…). */
  resolveProvider: () => Promise<LlmProvider>;
  /**
   * The "else" route: called when the local model hands a task off (`escalate`). The returned provider continues
   * the same task from the same history, and its tool calls still run on this Mac through `tools`.
   * Without it, an escalation finishes the task with the model's reason.
   */
  resolveFallback?: (reason: string) => Promise<LlmProvider>;
  tools: ToolExecutor;
  /**
   * Automatic mode (Settings): run steps that would ask for confirmation without asking. Never applies to
   * `alwaysAsk` steps (permission requests; app actions that send, delete, pay or quit), and the shell's hard
   * denylist still refuses what it refuses.
   */
  autoApprove?: () => boolean | Promise<boolean>;
  now?: () => number;
  newId?: () => string;
  timeoutMs?: number;
  maxToolCalls?: number;
}

export type TaskListener = (task: Task, all: Task[]) => void;

interface Pending {
  call: { tool: ToolName; args: Record<string, unknown> };
  resolve: (approved: boolean) => void;
}

export interface RespondOptions {
  /** Approve this and every later confirmation of the same task ("Allow for this task"). */
  forTask?: boolean;
}

interface RunCtx {
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  elapsed: number; // ms of running time used (paused while waiting for the user)
  startedAt: number;
  timedOut: boolean;
  cancelled: boolean;
}

class TimeoutError extends Error {}
class CancelledError extends Error {}

export class InputError extends Error {}

/** Validate pill input against the beta limits before it becomes a task. */
export function validateSubmit(input: SubmitInput): void {
  if (!input.prompt.trim()) throw new InputError("Type what you want Glint to do.");
  const atts = input.attachments ?? [];
  if (atts.length > MAX_ATTACHMENTS) throw new InputError(`At most ${MAX_ATTACHMENTS} attachments.`);
  for (const a of atts) if (a.bytes > MAX_ATTACHMENT_BYTES) throw new InputError(`${a.name} is larger than 5 MB.`);
}

const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Runs tasks one at a time through an LlmProvider, enforcing the beta guardrails in code:
 * - at most MAX_TOOL_CALLS tool calls (one more → too_complex)
 * - TASK_TIMEOUT_MS of running time (→ too_complex); the clock pauses while waiting for the user
 * - file-changing tools need confirmation (→ needs_input, resumed by `respond`)
 * A task waiting for confirmation does not block the queue.
 */
export class Orchestrator {
  private tasks = new Map<string, Task>();
  private order: string[] = [];
  /** Single runner slot (FIFO); resumed tasks jump the line. */
  private slotTaken = false;
  private waiters: (() => void)[] = [];
  private pending = new Map<string, Pending>();
  /** Tasks whose user chose "Allow for this task". */
  private trusted = new Set<string>();
  private ctx = new Map<string, RunCtx>();
  /** Chat context per running task (kept off the Task so stored history stays small). */
  private prior = new Map<string, PriorTurn[]>();
  private listeners = new Set<TaskListener>();
  private seq = 0;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly timeoutMs: number;
  private readonly maxToolCalls: number;

  constructor(private readonly deps: OrchestratorDeps) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? (() => `t_${Date.now().toString(36)}_${(this.seq++).toString(36)}`);
    this.timeoutMs = deps.timeoutMs ?? TASK_TIMEOUT_MS;
    this.maxToolCalls = deps.maxToolCalls ?? MAX_TOOL_CALLS;
  }

  subscribe(fn: TaskListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  list(): Task[] {
    return this.order.map((id) => this.tasks.get(id)!).filter(Boolean);
  }

  get(id: string): Task | undefined {
    return this.tasks.get(id);
  }

  /** Restore history (finished tasks only; anything unfinished is marked failed). */
  hydrate(history: Task[]): void {
    for (const t of history) {
      if (this.tasks.has(t.id)) continue;
      const fixed: Task = ["queued", "running", "needs_input"].includes(t.status)
        ? { ...t, status: "failed", headline: "Interrupted", finishedAt: t.finishedAt ?? this.now() }
        : t;
      this.tasks.set(t.id, fixed);
      this.order.push(t.id);
    }
  }

  clearFinished(): void {
    this.order = this.order.filter((id) => {
      const s = this.tasks.get(id)!.status;
      const keep = s === "queued" || s === "running" || s === "needs_input";
      if (!keep) this.tasks.delete(id);
      return keep;
    });
    const all = this.list();
    if (all[0]) this.emit(all[0]);
  }

  submit(input: SubmitInput): Task {
    validateSubmit(input);
    const task: Task = {
      id: input.id ?? this.newId(),
      prompt: input.prompt.trim(),
      selectedText: input.selectedText ?? null,
      selectedFrom: input.selectedFrom ?? null,
      frontApp: input.frontApp ?? null,
      chatId: input.chatId ?? null,
      attachments: input.attachments ?? [],
      status: "queued",
      runtime: "local",
      headline: `Queued: ${short(input.prompt.trim())}`,
      story: null,
      result: null,
      toolCalls: [],
      createdAt: this.now(),
      finishedAt: null,
    };
    this.tasks.set(task.id, task);
    this.order.unshift(task.id);
    if (input.prior?.length) this.prior.set(task.id, clipPrior(input.prior));
    this.emit(task);
    void this.run(task.id);
    return task;
  }

  /** Answer a confirmation request (Confirm = true, Cancel = false). */
  respond(taskId: string, approved: boolean, opts: RespondOptions = {}): boolean {
    const p = this.pending.get(taskId);
    if (!p) return false;
    this.pending.delete(taskId);
    if (approved && opts.forTask) this.trusted.add(taskId);
    p.resolve(approved);
    return true;
  }

  /** Stop a queued, running or waiting task. Late results are ignored. */
  cancel(taskId: string): boolean {
    const t = this.tasks.get(taskId);
    if (!t || !["queued", "running", "needs_input"].includes(t.status)) return false;
    const c = this.ctx.get(taskId);
    if (c) {
      c.cancelled = true;
      c.controller.abort();
    }
    const p = this.pending.get(taskId);
    if (p) {
      this.pending.delete(taskId);
      p.resolve(false);
    }
    if (!c) this.finish(taskId, "failed", { headline: "Stopped", story: "You stopped this task.", result: null });
    return true;
  }

  /** Pending confirmation for a task, if any. */
  pendingCall(taskId: string) {
    return this.pending.get(taskId)?.call;
  }

  private emit(task: Task) {
    const all = this.list();
    for (const l of this.listeners) l(task, all);
  }

  private update(id: string, patch: Partial<Task>): Task {
    const t = { ...this.tasks.get(id)!, ...patch };
    this.tasks.set(id, t);
    this.emit(t);
    return t;
  }

  private acquire(front = false): Promise<void> {
    if (!this.slotTaken) {
      this.slotTaken = true;
      return Promise.resolve();
    }
    return new Promise<void>((r) => (front ? this.waiters.unshift(r) : this.waiters.push(r)));
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next(); // hand the slot over directly
    else this.slotTaken = false;
  }

  /* ---------- timeout bookkeeping (running time only) ---------- */

  private startClock(id: string) {
    const c = this.ctx.get(id)!;
    c.startedAt = this.now();
    const remaining = Math.max(0, this.timeoutMs - c.elapsed);
    c.timer = setTimeout(() => {
      c.timedOut = true;
      c.controller.abort();
    }, remaining);
  }

  private stopClock(id: string) {
    const c = this.ctx.get(id)!;
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
    c.elapsed += this.now() - c.startedAt;
  }

  /** Await `p`, but reject as soon as the task's time budget runs out. */
  private guarded<T>(id: string, p: Promise<T>): Promise<T> {
    const c = this.ctx.get(id)!;
    const stopped = () => (c.cancelled ? new CancelledError() : new TimeoutError());
    if (c.controller.signal.aborted) return Promise.reject(stopped());
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(stopped());
      c.controller.signal.addEventListener("abort", onAbort, { once: true });
      p.then(
        (v) => {
          c.controller.signal.removeEventListener("abort", onAbort);
          if (c.timedOut || c.cancelled) reject(stopped());
          else resolve(v);
        },
        (e) => {
          c.controller.signal.removeEventListener("abort", onAbort);
          reject(c.timedOut || c.cancelled ? stopped() : e);
        },
      );
    });
  }

  /* ---------- the agent loop ---------- */

  private async run(id: string): Promise<void> {
    await this.acquire();
    let holding = true;
    let task = this.tasks.get(id)!;
    if (task.status !== "queued") {
      // Stopped while waiting in the queue.
      this.prior.delete(id);
      this.release();
      return;
    }
    const ctx: RunCtx = { controller: new AbortController(), timer: null, elapsed: 0, startedAt: this.now(), timedOut: false, cancelled: false };
    this.ctx.set(id, ctx);
    let escalated = false;
    try {
      let provider: LlmProvider;
      try {
        provider = await this.deps.resolveProvider();
      } catch (e) {
        this.finish(id, "failed", { headline: errMsg(e), story: "The task could not start.", result: null });
        return;
      }
      task = this.update(id, { status: "running", runtime: provider.runtime, headline: `Working: ${short(task.prompt)}` });
      this.startClock(id);

      for (;;) {
        task = this.tasks.get(id)!;
        const step = await this.guarded(
          id,
          provider.next(
            { prompt: task.prompt, prior: this.prior.get(id), selectedText: task.selectedText, selectedFrom: task.selectedFrom, frontApp: task.frontApp, attachments: task.attachments, history: task.toolCalls },
            ctx.controller.signal,
          ),
        );

        if (step.type === "final") {
          this.stopClock(id);
          this.finish(id, "done", { headline: step.headline, story: step.story, result: step.result });
          return;
        }

        if (step.type === "escalate") {
          // TODO(cloud-diversion): once BYOK/cloud providers exist, resolveFallback returns one and the task
          // continues there. File system and shell work never leaves the Mac: the cloud model only asks for
          // tool calls, which this loop still runs locally.
          if (escalated || !this.deps.resolveFallback) {
            this.stopClock(id);
            this.finish(id, "failed", {
              headline: "Needs a stronger model",
              story: `The on-device model handed this off: ${step.reason}`,
              result: "Cloud models are not connected yet.",
            });
            return;
          }
          escalated = true;
          provider = await this.guarded(id, this.deps.resolveFallback(step.reason));
          task = this.update(id, { runtime: provider.runtime, headline: `Handing off: ${short(step.reason)}` });
          continue;
        }

        // Guardrail: check BEFORE adding (Task.toolCalls is capped at MAX_TOOL_CALLS by the schema).
        if (task.toolCalls.length >= this.maxToolCalls) {
          this.stopClock(id);
          this.finish(id, "too_complex", {
            headline: TOO_COMPLEX_HEADLINE,
            story: `This needed more than ${this.maxToolCalls} steps, so I stopped. Try splitting it into smaller tasks.`,
            result: null,
          });
          return;
        }

        // Small models sometimes retry the exact call that just failed; answer from the last result instead.
        const same = task.toolCalls.find((c) => c.ok === false && c.tool === step.tool && sameArgs(c.args, step.args));
        if (same) {
          const repeat: ToolCall = {
            tool: step.tool,
            args: step.args,
            needsConfirmation: false,
            ok: false,
            result: `You already tried exactly this and it failed: ${same.result ?? ""}. Do something different.`,
          };
          this.update(id, { toolCalls: [...task.toolCalls, repeat] });
          continue;
        }

        const confirm = needsConfirmation(step.tool, step.args);
        const call: ToolCall = { tool: step.tool, args: step.args, needsConfirmation: confirm, result: null, ok: null };
        let calls = [...task.toolCalls, call];
        this.update(id, { toolCalls: calls, ...(step.note ? { headline: short(step.note, 60) } : {}) });

        let confirmed = false;
        const auto = confirm && !alwaysAsk(step.tool, step.args, task.toolCalls) && (this.trusted.has(id) || (await this.deps.autoApprove?.()) === true);
        if (auto) {
          confirmed = true;
        } else if (confirm) {
          this.stopClock(id);
          this.release(); // a task waiting for the user does not block the queue
          holding = false;
          const approved = await this.waitForUser(id, step.tool, step.args);
          if (ctx.cancelled) throw new CancelledError();
          if (!approved) {
            calls = withResult(calls, { ok: false, result: "Cancelled by you. Nothing changed." });
            this.finish(id, "done", {
              toolCalls: calls,
              headline: "Cancelled, nothing changed",
              story: "You chose not to make the change.",
              result: null,
            });
            return;
          }
          confirmed = true;
          this.update(id, { status: "running", headline: `Working: ${short(task.prompt)}` });
          await this.acquire(true);
          holding = true;
          this.startClock(id);
        }

        const res = await this.guarded(
          id,
          this.deps.tools.run(step.tool, step.args, { confirmed, signal: ctx.controller.signal }).catch((e) => ({ ok: false, result: errMsg(e) })),
        );
        calls = withResult(calls, { ok: res.ok, result: clip(res.result) });
        this.update(id, { toolCalls: calls });
      }
    } catch (e) {
      if (ctx.timer) clearTimeout(ctx.timer);
      if (e instanceof CancelledError) {
        this.finish(id, "failed", { headline: "Stopped", story: "You stopped this task.", result: null });
      } else if (e instanceof TimeoutError) {
        this.finish(id, "too_complex", {
          headline: TOO_COMPLEX_HEADLINE,
          story: `This took longer than ${Math.round(this.timeoutMs / 60_000)} minutes of running time, so I stopped.`,
          result: null,
        });
      } else {
        this.finish(id, "failed", { headline: short(errMsg(e), 60), story: "Something went wrong.", result: null });
      }
    } finally {
      if (ctx.timer) clearTimeout(ctx.timer);
      this.ctx.delete(id);
      this.prior.delete(id);
      this.trusted.delete(id);
      this.pending.delete(id);
      if (holding) this.release();
    }
  }

  /** Park the task in needs_input until the user answers via `respond`. */
  private waitForUser(id: string, tool: ToolName, args: Record<string, unknown>): Promise<boolean> {
    this.update(id, { status: "needs_input", headline: describeConfirmation(tool, args, this.tasks.get(id)?.toolCalls ?? []) });
    return new Promise<boolean>((resolve) => this.pending.set(id, { call: { tool, args }, resolve }));
  }

  private finish(id: string, status: Task["status"], patch: Partial<Task>) {
    this.update(id, { ...patch, status, finishedAt: this.now() });
  }
}

function clipPrior(turns: PriorTurn[]): PriorTurn[] {
  return turns.slice(-MAX_PRIOR_TURNS).map((t) => ({
    prompt: t.prompt,
    answer: t.answer.length > MAX_PRIOR_ANSWER_CHARS ? `${t.answer.slice(0, MAX_PRIOR_ANSWER_CHARS)}…` : t.answer,
  }));
}

function withResult(calls: ToolCall[], res: { ok: boolean; result: string }): ToolCall[] {
  const copy = calls.slice();
  copy[copy.length - 1] = { ...copy[copy.length - 1], ok: res.ok, result: res.result };
  return copy;
}

const sameArgs = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const sortKeys = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).sort(([x], [y]) => x.localeCompare(y)));

const clip = (s: string) =>
  s.length > MAX_TOOL_RESULT_CHARS ? `${s.slice(0, MAX_TOOL_RESULT_CHARS)}\n… ${s.length - MAX_TOOL_RESULT_CHARS} more characters cut` : s;
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
