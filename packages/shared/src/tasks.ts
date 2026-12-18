import { z } from "zod";

/**
 * Desktop task model (Glint pill → orchestrator → notch). Lives in the app's local SQLite, never sent to the API.
 * Guardrails are enforced by the orchestrator, not the model. The limits are sized for an agent loop on a local
 * Ollama model (slow first load, many small tool steps); the running-time clock pauses while waiting for the user.
 */
/** Driving an app takes many small steps (look, click, look, type…), so the cap is well above a file task's needs. */
export const MAX_TOOL_CALLS = 60;
export const TASK_TIMEOUT_MS = 10 * 60_000;
export const MAX_ATTACHMENTS = 2;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export const TaskStatus = z.enum(["queued", "running", "needs_input", "done", "failed", "too_complex"]);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** Notch colour for a status: green = done, yellow = needs input, red = failed / too complex. */
export const statusColour = (s: TaskStatus): "glow" | "green" | "yellow" | "red" =>
  s === "done" ? "green" : s === "needs_input" ? "yellow" : s === "failed" || s === "too_complex" ? "red" : "glow";

/** Where the model ran. Tools always run on the Mac, whatever the runtime. */
export const Runtime = z.enum(["local", "byok"]);
export type Runtime = z.infer<typeof Runtime>;

export const ToolName = z.enum([
  "find_file",
  "list_dir",
  "glob",
  "grep",
  "read_file",
  "write_file",
  "edit_file",
  "rename_move",
  "bash",
  "open",
  "point_at",
  "ask_permission",
  "web_search",
  "web_fetch",
  // Computer use (Accessibility): read an app's window, act on its elements.
  "ui_tree",
  "ui_click",
  "ui_type",
  "key_press",
]);

/** Tools that control other apps: they ask first, like file changes ("Allow for this task" covers the rest). */
export const UI_ACTION_TOOLS: readonly ToolName[] = ["ui_click", "ui_type", "key_press"];
export type ToolName = z.infer<typeof ToolName>;

/** Tools that change files: always need user confirmation (task goes to needs_input). `bash` is decided per command. */
export const FILE_CHANGING_TOOLS: readonly ToolName[] = ["rename_move", "write_file", "edit_file"];

/** Notch headline when a task hits the step cap or the timeout. */
export const TOO_COMPLEX_HEADLINE = "Too complex for beta";

export const ToolCall = z.object({
  tool: ToolName,
  args: z.record(z.string(), z.unknown()),
  needsConfirmation: z.boolean(), // file changes always true
  result: z.string().nullable(),
  ok: z.boolean().nullable(),
});
export type ToolCall = z.infer<typeof ToolCall>;

export const Task = z.object({
  id: z.string(),
  prompt: z.string(),
  selectedText: z.string().nullable(),
  /** App the selected text came from. */
  selectedFrom: z.string().nullable().optional(),
  /** App the user was in when they opened Glint (what "this" or "the text box" refers to). */
  frontApp: z.string().nullable().optional(),
  /** Chat this task is a turn of (the pill's conversation); absent for tasks started elsewhere. */
  chatId: z.string().nullable().optional(),
  attachments: z.array(z.object({ name: z.string(), bytes: z.number().int() })).max(MAX_ATTACHMENTS),
  status: TaskStatus,
  runtime: Runtime,
  headline: z.string(), // one line for the notch
  story: z.string().nullable(), // short "what I did"
  result: z.string().nullable(),
  toolCalls: z.array(ToolCall).max(MAX_TOOL_CALLS),
  createdAt: z.number().int(), // epoch ms
  finishedAt: z.number().int().nullable(),
});
export type Task = z.infer<typeof Task>;

export const ByokProvider = z.enum(["anthropic", "openai", "kimi"]);
export type ByokProvider = z.infer<typeof ByokProvider>;
