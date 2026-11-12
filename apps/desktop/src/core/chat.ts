import type { Task } from "@glint/shared";
import { liveStep } from "./taskText";
import type { PriorTurn } from "./types";

/**
 * Chats live in the pill and are stored on this Mac only (the "chats" store). Each turn is one orchestrator task:
 * the pill picks the task id, sends the earlier turns along, and the notch forwards the task's progress back.
 */
export interface Turn {
  /** The task id. */
  id: string;
  prompt: string;
  selectedFrom?: string | null;
  status: Task["status"];
  headline: string;
  result: string | null;
  /** What the task is doing right now (while active). */
  step?: string;
  createdAt: number;
  finishedAt: number | null;
}

export interface Chat {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: Turn[];
}

export const MAX_CHATS = 100;
/** Opening the pill after this long without activity starts a fresh chat (the old one stays in history). */
export const CHAT_IDLE_MS = 15 * 60_000;
const ACTIVE = new Set<Task["status"]>(["queued", "running", "needs_input"]);

export const isActive = (t: Turn) => ACTIVE.has(t.status);

const uid = (p: string) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export const newChat = (now = Date.now()): Chat => ({ id: uid("c"), title: "New chat", createdAt: now, updatedAt: now, turns: [] });

/** A chat's title: its first request, on one short line. */
export function chatTitle(prompt: string): string {
  const line = prompt.replace(/[#>*_`]/g, "").split("\n").map((l) => l.trim()).find(Boolean) ?? "New chat";
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** Start a turn in `chat`: returns the updated chat and the new turn. */
export function addTurn(chat: Chat, prompt: string, selectedFrom: string | null, now = Date.now()): { chat: Chat; turn: Turn } {
  const turn: Turn = { id: uid("t"), prompt, selectedFrom, status: "queued", headline: "", result: null, step: "Thinking", createdAt: now, finishedAt: null };
  const title = chat.turns.length === 0 ? chatTitle(prompt) : chat.title;
  return { chat: { ...chat, title, updatedAt: now, turns: [...chat.turns, turn] }, turn };
}

/** Apply a task update to whichever chat holds that turn. Unknown tasks leave `chats` as is. */
export function applyTask(chats: Chat[], task: Task): Chat[] {
  if (!task.chatId) return chats;
  const i = chats.findIndex((c) => c.id === task.chatId);
  if (i < 0) return chats;
  const chat = chats[i];
  const j = chat.turns.findIndex((t) => t.id === task.id);
  if (j < 0) return chats;
  const turn: Turn = {
    ...chat.turns[j],
    status: task.status,
    headline: task.headline,
    result: task.result,
    step: ACTIVE.has(task.status) ? liveStep(task) : undefined,
    finishedAt: task.finishedAt,
  };
  const turns = chat.turns.slice();
  turns[j] = turn;
  const next = chats.slice();
  next[i] = { ...chat, turns, updatedAt: Math.max(chat.updatedAt, task.finishedAt ?? 0) };
  return next;
}

/** The answer as the model should remember it: headline, then the text (with any ```ui block). */
export const turnAnswer = (t: Turn) => [t.headline, t.result].filter(Boolean).join("\n");

/** Earlier turns sent with a new request: finished ones only. */
export const priorTurns = (chat: Chat): PriorTurn[] =>
  chat.turns.filter((t) => !isActive(t) && (t.result || t.headline)).map((t) => ({ prompt: t.prompt, answer: turnAnswer(t) }));

/** Saved chats on load: turns still running when Glint quit can't finish any more. */
export const restoreChats = (saved: Chat[] | null): Chat[] =>
  (saved ?? []).map((c) => ({
    ...c,
    turns: c.turns.map((t) => (isActive(t) ? { ...t, status: "failed" as const, headline: "Interrupted", step: undefined, finishedAt: t.finishedAt ?? c.updatedAt } : t)),
  }));

/** Newest first, empty chats dropped, capped. */
export const forStorage = (chats: Chat[]): Chat[] =>
  chats
    .filter((c) => c.turns.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CHATS)
    .map((c) => ({ ...c, turns: c.turns.map(({ step: _step, ...t }) => t) }));
