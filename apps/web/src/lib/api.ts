import {
  AddNoteRequest,
  ApiError,
  AuditPage,
  CustomerActionRequest,
  CustomerDetail,
  CustomerPage,
  DashboardStats,
  DevOutboxResponse,
  InviteRequest,
  type ApiErrorCode,
  type CustomerListQuery,
  type LeadListQuery,
  InviteResponse,
  LeadPage,
  Ok,
  WaitlistRequest,
  WaitlistResponse,
} from "@glint/shared";
import { z } from "zod";
import { getToken } from "./auth";
import { buildQuery, type QueryInput } from "./query";

export const API_URL = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:8787").replace(/\/+$/, "");

export type ClientErrorCode = "network_error" | "invalid_response";

/** Thrown for every failed API call. `code` comes from the API's `ApiError` body when present. */
export class ApiClientError extends Error {
  readonly status: number;
  /** One of the shared `ApiErrorCode`s, or a client-side code (`network_error`, `invalid_response`). Kept open so new API codes never break the UI. */
  readonly code: ApiErrorCode | ClientErrorCode | (string & {});
  readonly details?: unknown;

  constructor(status: number, code: ApiErrorCode | ClientErrorCode | (string & {}), message: string, details?: unknown) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type FetchLike = typeof fetch;

export interface ApiClientOptions {
  baseUrl?: string;
  getToken?: () => string | null;
  fetch?: FetchLike;
}

interface RequestOptions<S extends z.ZodType> {
  method?: "GET" | "POST";
  query?: QueryInput;
  body?: unknown;
  schema: S;
  auth?: boolean;
}

export function createApiClient(opts: ApiClientOptions = {}) {
  const baseUrl = (opts.baseUrl ?? API_URL).replace(/\/+$/, "");
  const tokenFn = opts.getToken ?? getToken;
  const doFetch: FetchLike = (...args) => (opts.fetch ?? globalThis.fetch)(...args);

  async function raw(path: string, { method = "GET", query, body, auth = false }: Omit<RequestOptions<z.ZodType>, "schema">) {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth) {
      const token = tokenFn();
      if (!token) throw new ApiClientError(401, "unauthorized", "You are signed out. Sign in again.");
      headers.authorization = `Bearer ${token}`;
    }
    let res: Response;
    try {
      res = await doFetch(`${baseUrl}${path}${buildQuery(query)}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiClientError(0, "network_error", `Can't reach the Glint API at ${baseUrl}. Check your connection and try again.`);
    }
    const json: unknown = await res.json().catch(() => undefined);
    if (!res.ok) {
      const parsed = ApiError.safeParse(json);
      if (parsed.success) {
        const { code, message, details } = parsed.data.error;
        throw new ApiClientError(res.status, code, message, details);
      }
      throw new ApiClientError(res.status, "http_error", `Request failed (${res.status}).`);
    }
    return json;
  }

  async function request<S extends z.ZodType>(path: string, opts: RequestOptions<S>): Promise<z.infer<S>> {
    const json = await raw(path, opts);
    const parsed = opts.schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiClientError(500, "invalid_response", "The API returned an unexpected response.", parsed.error.issues);
    }
    return parsed.data;
  }

  return {
    baseUrl,

    /* public */
    joinWaitlist: async (body: WaitlistRequest) =>
      request("/api/waitlist", { method: "POST", body: WaitlistRequest.parse(body), schema: WaitlistResponse }),
    confirmEmail: (token: string) => request("/api/waitlist/confirm", { query: { token }, schema: Ok }),
    unsubscribe: (token: string) => request("/api/waitlist/unsubscribe", { query: { token }, schema: Ok }),
    downloadUrl: (code: string) => `${baseUrl}/api/download${buildQuery({ code })}`,

    /* admin */
    stats: () => request("/api/admin/stats", { auth: true, schema: DashboardStats }),
    leads: (query: LeadListQuery) => request("/api/admin/leads", { auth: true, query, schema: LeadPage }),
    invite: async (body: InviteRequest) =>
      request("/api/admin/leads/invite", { method: "POST", auth: true, body: InviteRequest.parse(body), schema: InviteResponse }),
    resendConfirmation: (leadId: string) =>
      request(`/api/admin/leads/${encodeURIComponent(leadId)}/resend-confirmation`, { method: "POST", auth: true, schema: Ok }),
    customers: (query: CustomerListQuery) => request("/api/admin/customers", { auth: true, query, schema: CustomerPage }),
    customer: (userId: string) =>
      request(`/api/admin/customers/${encodeURIComponent(userId)}`, { auth: true, schema: CustomerDetail }),
    customerAction: async (userId: string, body: CustomerActionRequest) =>
      request(`/api/admin/customers/${encodeURIComponent(userId)}/actions`, {
        method: "POST",
        auth: true,
        body: CustomerActionRequest.parse(body),
        schema: CustomerDetail,
      }),
    addNote: async (userId: string, text: string) =>
      request(`/api/admin/customers/${encodeURIComponent(userId)}/notes`, {
        method: "POST",
        auth: true,
        body: AddNoteRequest.parse({ text }),
        schema: CustomerDetail,
      }),
    exportCustomer: (userId: string) =>
      raw(`/api/admin/customers/${encodeURIComponent(userId)}/export`, { auth: true }),
    audit: (query: QueryInput) => request("/api/admin/audit", { auth: true, query, schema: AuditPage }),
    outbox: () => request("/api/dev/outbox", { schema: DevOutboxResponse }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

export const api = createApiClient();

/** Human-readable message for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) return err.message;
  if (err instanceof z.ZodError) return err.issues[0]?.message ?? "Invalid input.";
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}
