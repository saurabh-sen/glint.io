import { devToken, devUidFromEmail, type ByokProvider, type Plan, type Task } from "@glint/shared";
import { createApiClient, DEFAULT_API_URL, type ApiClient } from "../core/apiClient";
import { LicenceManager, type CachedLicence } from "../core/licence";
import type { SecretStore } from "../core/secretStore";
import { EVENTS, apiFetch, send, storeRead, storeWrite, systemInfo, TauriSecretStore, isTauri } from "../bridge/tauri";
import { MemorySecretStore } from "../core/secretStore";
import { DEFAULT_OLLAMA_MODEL, DEFAULT_OLLAMA_URL } from "../core/ollama";
import { DEFAULT_BASE_URLS, DEFAULT_CLOUD_MODELS, DEFAULT_LADDER, type Effort } from "../core/cloud";

export type OnboardingStep = "signin" | "permissions" | "plan" | "byok" | "ondevice" | "tutorial" | "done";

export interface Settings {
  account: { uid: string; email: string } | null;
  onboarding: OnboardingStep;
  plan: Plan;
  byokProvider: ByokProvider;
  modelId: string | null;
  modelReady: boolean;
  lastHeartbeatAt: number | null;
  /**
   * Local mode: skip sign-in, plan and licence and run every task on Ollama.
   * TODO(auth): default this to false and restore the plan/licence gate once auth and the database are live.
   */
  localMode: boolean;
  ollamaUrl: string;
  ollamaModel: string;
  /** Ollama context window (tokens). */
  ollamaNumCtx: number;
  /** Let thinking models reason before each step (much slower). */
  ollamaThink: boolean;
  /** The model that runs tasks in local mode: Ollama on this Mac, or a hosted model with the user's own key. */
  brain: "ollama" | "claude-auto" | ByokProvider;
  /** Claude Auto: the [simple, standard, complex] models. */
  autoLadder: [string, string, string];
  /** Model name per hosted provider. */
  cloudModels: Record<ByokProvider, string>;
  /** Address of the OpenAI-compatible API (OpenAI, OpenRouter, Groq, …). */
  openaiBaseUrl: string;
  /** How much Claude thinks per step: low is fastest. */
  claudeEffort: Effort;
  /** Save the steps of app tasks and replay them for the same request without a model. */
  actionCache: boolean;
  /**
   * Steps that change things (edits, writes, non-read-only commands): "ask" waits for Confirm in the notch,
   * "auto" runs them straight away. Permission requests always ask; blocked commands stay blocked.
   */
  approvalMode: "ask" | "auto";
  /** Let the agent search the web (DuckDuckGo, no account) and read public pages. Only the query and URLs leave the Mac. */
  webAccess: boolean;
  /** Notch material: tinted Liquid Glass (macOS 26+) or solid black. */
  islandMaterial: "glass" | "solid";
}

export const DEFAULT_SETTINGS: Settings = {
  account: null,
  onboarding: "signin",
  plan: "none",
  byokProvider: "anthropic",
  modelId: null,
  modelReady: false,
  lastHeartbeatAt: null,
  localMode: true,
  ollamaUrl: DEFAULT_OLLAMA_URL,
  ollamaModel: DEFAULT_OLLAMA_MODEL,
  ollamaNumCtx: 16_384,
  ollamaThink: false,
  brain: "ollama",
  autoLadder: DEFAULT_LADDER,
  cloudModels: DEFAULT_CLOUD_MODELS,
  openaiBaseUrl: DEFAULT_BASE_URLS.openai,
  claudeEffort: "low",
  actionCache: true,
  islandMaterial: "glass",
  approvalMode: "ask",
  webAccess: true,
};

let current: Settings | null = null;

export async function loadSettings(): Promise<Settings> {
  const s = await storeRead<Partial<Settings>>("settings").catch(() => null);
  current = { ...DEFAULT_SETTINGS, ...(s ?? {}) };
  return current;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const base = current ?? (await loadSettings());
  current = { ...base, ...patch };
  await storeWrite("settings", current);
  await send(EVENTS.settingsChanged, null);
  return current;
}

/** Placeholder identity until Firebase: a stable uid derived from the email. */
export const uidFor = devUidFromEmail;

export const apiUrl: string = (import.meta.env.VITE_API_URL as string | undefined) ?? DEFAULT_API_URL;

export const api: ApiClient = createApiClient({
  baseUrl: apiUrl,
  fetch: apiFetch,
  getToken: () => (current?.account ? devToken(current.account.uid, current.account.email) : null),
});

export const secrets: SecretStore = isTauri() ? new TauriSecretStore() : new MemorySecretStore();

const licenceCache = {
  load: () => storeRead<CachedLicence>("licence").catch(() => null),
  save: (v: CachedLicence | null) => storeWrite("licence", v),
};

let lm: Promise<LicenceManager> | null = null;
export function licenceManager(): Promise<LicenceManager> {
  lm ??= systemInfo()
    .then((s) => new LicenceManager(api, licenceCache, s.deviceHash))
    .catch((e) => {
      lm = null;
      throw e;
    });
  return lm;
}

export const HEARTBEAT_MS = 24 * 3600_000;

/** Counts only, never content. */
export async function heartbeat(tasks: Task[]): Promise<void> {
  const s = current ?? (await loadSettings());
  if (!s.account) return;
  const sys = await systemInfo();
  const since = s.lastHeartbeatAt ?? 0;
  const finished = tasks.filter((t) => t.finishedAt && t.finishedAt > since); // since the last heartbeat
  await api.heartbeat({
    deviceHash: sys.deviceHash,
    appVersion: sys.appVersion,
    modelTier: s.modelId ?? undefined,
    tasks: finished.length,
    failures: finished.filter((t) => t.status === "failed" || t.status === "too_complex").length,
    localTasks: finished.filter((t) => t.runtime === "local").length,
    byokTasks: finished.filter((t) => t.runtime === "byok").length,
  });
  await saveSettings({ lastHeartbeatAt: Date.now() });
}

/** Placeholder haptics/sound hook. TODO(feedback): NSHapticFeedbackManager + subtle sounds via a Swift plugin. */
export function feedback(_kind: "open" | "select" | "submit" | "done" | "error"): void {}
