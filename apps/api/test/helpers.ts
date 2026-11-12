import { ApiError, ApiErrorCode, DevOutboxResponse, devToken, devUidFromEmail, type CustomerDetail } from "@glint/shared";
import { expect, onTestFinished } from "vitest";
import { createApp } from "../src/app";
import { loadConfig, type Config } from "../src/config";
import { PostgresStore } from "../src/adapters/postgres-store";
import { buildDeps } from "../src/deps";
import { seed } from "../src/seed";
import { freshSchema } from "./pg/schema";

export const API = "http://api.test";
export const ADMIN_UID = devUidFromEmail("admin@glint.dev");
export const ADMIN = devToken(ADMIN_UID, "admin@glint.dev", true);
/** Maps an emailed web link (/confirm, /unsubscribe, /download) to the API call that web page makes. */
export function toApi(link: string) {
  const u = new URL(link);
  const map: Record<string, string> = { "/confirm": "/api/waitlist/confirm", "/unsubscribe": "/api/waitlist/unsubscribe", "/download": "/api/download" };
  const path = map[u.pathname];
  if (!path) throw new Error(`no API mapping for ${link}`);
  return `${path}${u.search}`;
}

export const hash = (s: string) => `${s}-0123456789abcdef`.padEnd(20, "x");

export async function makeApp(opts: { seed?: boolean; config?: Partial<Config>; now?: Date } = {}) {
  let current = opts.now ?? new Date();
  const clock = {
    now: () => new Date(current),
    set: (d: Date) => (current = d),
    advance: (ms: number) => (current = new Date(current.getTime() + ms)),
  };
  const config = loadConfig({ NODE_ENV: "test" }, { apiUrl: API, webOrigin: "http://web.test", ...opts.config });
  const store = await testStore();
  const deps = buildDeps(config, { now: clock.now, ...(store && { store }) });
  if (opts.seed) await seed(deps.store, clock.now());
  const app = createApp(deps);

  async function req(method: string, path: string, init: { token?: string; body?: unknown; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...init.headers };
    if (init.token) headers.authorization = `Bearer ${init.token}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    const res = await app.request(path.replace(API, ""), {
      method,
      headers,
      body: init.body === undefined ? undefined : typeof init.body === "string" ? init.body : JSON.stringify(init.body),
    });
    const text = await res.text();
    let json: unknown = undefined;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function outbox(to?: string) {
    const r = await req("GET", "/api/dev/outbox");
    const emails = DevOutboxResponse.parse(r.json).emails;
    return to ? emails.filter((e) => e.to === to) : emails;
  }

  /** Waitlist → confirm via emailed link → admin invite. Returns the lead id and invite code. */
  async function invitedLead(email: string) {
    expect((await req("POST", "/api/waitlist", { body: waitlistBody(email) })).status).toBe(200);
    const confirm = (await outbox(email)).find((e) => e.template === "confirm")!.links[0]!;
    expect((await req("GET", toApi(confirm))).status).toBe(200);
    const leads = await req("GET", `/api/admin/leads?q=${encodeURIComponent(email)}`, { token: ADMIN });
    const leadId = (leads.json as { items: { id: string }[] }).items[0]!.id;
    const inv = await req("POST", "/api/admin/leads/invite", { token: ADMIN, body: { leadIds: [leadId] } });
    const code = (inv.json as { invited: { inviteCode: string }[] }).invited[0]!.inviteCode;
    return { leadId, code };
  }

  /** Invited user signs in from the desktop app and registers a device. */
  async function onboardedUser(uid: string, email: string, deviceHash = hash(uid)) {
    const { code } = await invitedLead(email);
    const token = devToken(uid, email);
    expect((await req("POST", "/api/session", { token, body: { inviteCode: code } })).status).toBe(200);
    expect((await req("POST", "/api/devices/register", { token, body: { deviceHash } })).status).toBe(200);
    return { token, deviceHash, code };
  }

  return { app, deps, clock, req, outbox, invitedLead, onboardedUser };
}

/** Memory store by default; with TEST_DATABASE_URL, a Postgres store in a throwaway schema (`pnpm test:pg`). */
async function testStore() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return undefined;
  const { schema, drop } = await freshSchema(url);
  const store = new PostgresStore({ connectionString: url, schema, max: 3 });
  onTestFinished(async () => {
    await store.close();
    await drop();
  });
  return store;
}

export const waitlistBody = (email: string, extra: Record<string, unknown> = {}) => ({
  email,
  name: "Test User",
  macRam: "16",
  consent: true,
  turnstileToken: "dev-ok",
  ...extra,
});

/** Asserts a non-2xx response is an ApiError with the code. */
export function expectError(r: { status: number; json: unknown }, status: number, code: ApiErrorCode) {
  expect(r.status, JSON.stringify(r.json)).toBe(status);
  const actual = ApiError.parse(r.json).error.code;
  expect(ApiErrorCode.options).toContain(actual);
  expect(actual).toBe(code);
}

export type { CustomerDetail };
