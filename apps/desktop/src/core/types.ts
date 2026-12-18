import type { Runtime, ToolCall, ToolName } from "@glint/shared";

/** An earlier turn of the same chat: what the user asked and what Glint answered. */
export interface PriorTurn {
  prompt: string;
  answer: string;
}

/** What the provider sees: the user's request plus every tool call made so far (with results). */
export interface ProviderInput {
  prompt: string;
  /** Earlier turns of the chat, oldest first, so follow-ups ("and in euros?") have context. */
  prior?: PriorTurn[];
  selectedText: string | null;
  selectedFrom?: string | null;
  /** App the user was in when they opened Glint. */
  frontApp?: string | null;
  attachments: { name: string; bytes: number }[];
  history: ToolCall[];
}

/**
 * One step of the agent loop: call a tool, finish, or hand the task to a stronger (cloud) model.
 * `note` is the model's own text that came with a tool call ("Let me check the folder first").
 */
export type ProviderStep =
  | { type: "tool"; tool: ToolName; args: Record<string, unknown>; note?: string }
  | { type: "final"; headline: string; story: string; result: string }
  | { type: "escalate"; reason: string };

export interface LlmProvider {
  readonly runtime: Runtime;
  readonly name: string;
  next(input: ProviderInput, signal: AbortSignal): Promise<ProviderStep>;
}

export interface ToolResult {
  ok: boolean;
  result: string;
}

/** Executes a tool (Rust commands in the app, fakes in tests). Must not be called for unconfirmed file changes. */
export interface ToolExecutor {
  run(tool: ToolName, args: Record<string, unknown>, opts: { confirmed: boolean; signal?: AbortSignal }): Promise<ToolResult>;
}
