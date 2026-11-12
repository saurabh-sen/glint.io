import {
  ApiError,
  ChoosePlanResponse,
  CheckoutResponse,
  DeviceRegisterResponse,
  LicenceTokenResponse,
  ModelManifest,
  Ok,
  SessionResponse,
  TrialStartResponse,
  type Plan,
} from "@glint/shared";
import type { z } from "zod";

export const DEFAULT_API_URL = "http://localhost:8787";

export type ApiErrorKind = "offline" | "http" | "invalid_response";

export class ApiRequestError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
  }
  get userMessage(): string {
    if (this.kind === "offline") return "Can't reach Glint's servers. Check your connection and try again.";
    if (this.kind === "invalid_response") return "Glint's server sent something unexpected. Try again later.";
    return this.message;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  baseUrl?: string;
  fetch: FetchLike;
  /** Bearer token provider (placeholder: devToken(uid, email)). */
  getToken: () => string | null;
  timeoutMs?: number;
}

export interface HeartbeatInput {
  deviceHash: string;
  appVersion: string;
  modelTier?: string;
  tasks: number;
  failures: number;
  localTasks: number;
  byokTasks: number;
}

/** Typed client for the desktop endpoints. Every response is parsed with the shared zod schemas. */
export function createApiClient(opts: ApiClientOptions) {
  const base = (opts.baseUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? 10_000;

  async function call<S extends z.ZodType>(method: "GET" | "POST", path: string, schema: S, body?: unknown, auth = true): Promise<z.infer<S>> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth) {
      const t = opts.getToken();
      if (!t) throw new ApiRequestError("http", "You're signed out. Sign in again.", 401, "unauthorized");
      headers.authorization = `Bearer ${t}`;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Response;
    try {
      res = await opts.fetch(`${base}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ApiRequestError("offline", e instanceof Error ? e.message : "network error");
    } finally {
      clearTimeout(timer);
    }
    let json: unknown = null;
    try {
      const text = await res.text();
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = ApiError.safeParse(json);
      if (err.success) throw new ApiRequestError("http", err.data.error.message, res.status, err.data.error.code);
      throw new ApiRequestError("http", `Request failed (${res.status})`, res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new ApiRequestError("invalid_response", `Unexpected response from ${path}`, res.status);
    return parsed.data;
  }

  return {
    session: (inviteCode?: string) => call("POST", "/api/session", SessionResponse, inviteCode ? { inviteCode } : {}),
    me: () => call("GET", "/api/me", SessionResponse),
    registerDevice: (req: { deviceHash: string; macChip?: string; ramGb?: number; osVersion?: string; appVersion?: string }) =>
      call("POST", "/api/devices/register", DeviceRegisterResponse, req),
    choosePlan: (plan: Exclude<Plan, "none">) => call("POST", "/api/plan", ChoosePlanResponse, { plan }),
    startTrial: (deviceHash: string) => call("POST", "/api/trial/start", TrialStartResponse, { deviceHash }),
    licenceToken: (deviceHash: string) => call("POST", "/api/licence/token", LicenceTokenResponse, { deviceHash }),
    heartbeat: (req: HeartbeatInput) => call("POST", "/api/devices/heartbeat", Ok, req),
    checkout: () => call("POST", "/api/checkout", CheckoutResponse, {}),
    modelManifest: () => call("GET", "/api/models/manifest", ModelManifest, undefined, false),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
