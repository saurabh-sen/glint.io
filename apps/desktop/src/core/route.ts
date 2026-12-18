import type { ToolCall } from "@glint/shared";
import type { ProviderInput } from "./types";

/**
 * Claude Auto: pick the cheapest model that should manage a task, and move up when it doesn't.
 * Tier 0 = Haiku (simple), 1 = Sonnet (standard), 2 = Opus (complex). Pure functions, no model calls, so routing
 * adds no time to a task. Moves are only ever upward: Opus reads Haiku's and Sonnet's thinking blocks, not the reverse.
 */

export type Tier = 0 | 1 | 2;
export const TIER_NAMES = ["simple", "standard", "complex"] as const;

export const DEFAULT_LADDER: [string, string, string] = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];

/** Steps a tier may take before the task moves up (the orchestrator's own cap still applies on top). */
export const STEP_BUDGET: Record<Tier, number> = { 0: 8, 1: 20, 2: Infinity };

/**
 * What each action in a request needs, by its verb and object. A request is split into actions ("open Brave and
 * then YouTube" → 2 actions) and goes to the tier of its hardest action, so a chain of quick actions stays simple.
 */
const HARD =
  /\b(summar\w*|analy[sz]\w*|insights?|report|charts?|graphs?|excel|spreadsheets?|xlsx|csv|refactor|debug|fix (the|a|this|my) (bug|build|tests?|errors?)|failing tests?|codebase|repo(sitory)?|migrat\w*|organi[sz]e|clean ?up|research|compare|investigate|plan (a|my|the)|across|every (file|folder|e?-?mail|message)|all (of )?(my |the )?(files|e?-?mails|messages|photos|documents))\b/i;
const WRITING =
  /\b(write|compose|draft|reply|respond|answer (him|her|them)|rewrite|edit|translate|fill( in| out)?|create|make|add|rename|move|schedule|book|set up|e?-?mail (to|him|her|them)|message (to|him|her|them))\b/i;
/** Quick actions: launching, navigating, a single click or key. */
const QUICK =
  /^(please\s+)?(open|launch|start|go( back)? to|switch to|show( me)?|close|quit|play|pause|resume|search( for)?|look up|find|click|press|tap|scroll|select|copy|paste|send( it)?|mute|unmute|turn (on|off)|what('s| is| are)|who|when|where|how (much|many|long))\b/i;

/** "open Brave and then YouTube, then search cats" → ["open Brave", "YouTube", "search cats"]. */
export function splitActions(prompt: string): string[] {
  return prompt
    .split(/\s*(?:\band then\b|\bthen\b|\bafter that\b|\bafterwards\b|\band also\b|;|\n|\.\s+|,\s*and\b|,|\band\b(?=\s+(?:open|go|write|send|copy|share|grab|take|make|create|reply|compose|search|play|email|mail|summar|analy|attach|click|press)))\s*/i)
    .map((a) => a.trim())
    .filter(Boolean);
}

function actionTier(action: string): Tier {
  if (HARD.test(action)) return 2;
  if (WRITING.test(action)) return 1;
  if (QUICK.test(action) || action.split(/\s+/).length <= 4) return 0;
  return 1;
}

export interface TierChoice {
  tier: Tier;
  reason: string;
}

export function pickTier(input: Pick<ProviderInput, "prompt" | "selectedText" | "attachments" | "prior">): TierChoice {
  const p = input.prompt.trim();
  if (input.attachments.length > 0) return { tier: 2, reason: "has attachments" };
  if (p.length > 400) return { tier: 2, reason: "long request" };
  const actions = splitActions(p);
  const tiers = actions.map(actionTier);
  const top = Math.max(0, ...tiers) as Tier;
  if (top === 2) return { tier: 2, reason: "analysis, reports or code" };
  // Writing as part of a longer chain (write it, send it, then share it) is planning work too.
  if (top === 1 && actions.length >= 4) return { tier: 2, reason: `${actions.length} steps with writing` };
  if (top === 1) return { tier: 1, reason: "writing" };
  if ((input.selectedText?.length ?? 0) > 2000) return { tier: 1, reason: "long selected text" };
  return { tier: 0, reason: actions.length > 1 ? `${actions.length} quick actions` : "quick action" };
}

const sameCall = (a: ToolCall, b: ToolCall) => a.tool === b.tool && JSON.stringify(a.args) === JSON.stringify(b.args);

/**
 * Should the task move up before the next step? Only looks at steps taken since the last move (`since`), so one
 * bad patch moves it up once, not again on every step.
 */
export function shouldEscalate(history: ToolCall[], tier: Tier, since: number): string | null {
  if (tier >= 2) return null;
  const recent = history.slice(since);
  const [a, b] = recent.slice(-2);
  if (a && b && a.ok === false && b.ok === false) return "2 failed steps in a row";
  if (a && b && sameCall(a, b)) return "repeated the same step";
  if (recent.length >= STEP_BUDGET[tier]) return `over ${STEP_BUDGET[tier]} steps`;
  return null;
}

/** "Claude Haiku 5.5" from "claude-haiku-5-5"; other names pass through. */
export function modelLabel(model: string): string {
  const m = model.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?$/);
  if (!m) return model;
  return `${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
}
