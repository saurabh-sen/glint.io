import { describe, expect, it, vi } from "vitest";
import { devToken } from "@glint/shared";
import { ApiRequestError, createApiClient, type FetchLike } from "./apiClient";

const ISO = "2026-11-07T10:00:00.000Z";
const profile = {
  userId: "u1",
  email: "a@b.co",
  leadId: null,
  plan: "none",
  role: "user",
  status: "active",
  trialStartedAt: null,
  trialEndsAt: null,
  trialExtendedDays: 0,
  compUntil: null,
  createdAt: ISO,
};

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function client(fetchImpl: FetchLike, token: string | null = devToken("u1", "a@b.co")) {
  const f = vi.fn(fetchImpl);
  return { api: createApiClient({ baseUrl: "http://api.test/", fetch: f, getToken: () => token }), f };
}

describe("api client", () => {
  it("sends bearer + JSON and parses the session", async () => {
    const { api, f } = client(async () => json(200, { profile }));
    const r = await api.session("INV-123");
    expect(r.profile.email).toBe("a@b.co");
    const [url, init] = f.mock.calls[0];
    expect(url).toBe("http://api.test/api/session");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).authorization).toBe("Bearer dev:u1:a@b.co");
    expect(JSON.parse(String(init?.body))).toEqual({ inviteCode: "INV-123" });
  });

  it("maps ApiError bodies to ApiRequestError(http)", async () => {
    const { api } = client(async () => json(409, { error: { code: "trial_already_used", message: "Trial already used on this Mac" } }));
    const err = await api.startTrial("a".repeat(64)).catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ kind: "http", status: 409, code: "trial_already_used", message: "Trial already used on this Mac" });
  });

  it("maps network failures to offline", async () => {
    const { api } = client(async () => {
      throw new TypeError("Failed to fetch");
    });
    const err = await api.me().catch((e) => e);
    expect(err).toMatchObject({ kind: "offline" });
    expect(err.userMessage).toMatch(/Can't reach/);
  });

  it("rejects responses that don't match the contract", async () => {
    const { api } = client(async () => json(200, { profile: { nope: true } }));
    await expect(api.me()).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("non-JSON error bodies still produce an http error", async () => {
    const { api } = client(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(api.me()).rejects.toMatchObject({ kind: "http", status: 502 });
  });

  it("refuses authed calls when signed out", async () => {
    const { api, f } = client(async () => json(200, {}), null);
    await expect(api.me()).rejects.toMatchObject({ status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it("manifest is unauthenticated GET", async () => {
    const { api, f } = client(async () => json(200, { models: [{ id: "qwen-4b", name: "Q", minRamGb: 8, sizeBytes: 1, url: "u", sha256: "s" }] }), null);
    const m = await api.modelManifest();
    expect(m.models[0].id).toBe("qwen-4b");
    expect(f.mock.calls[0][1]?.method).toBe("GET");
  });

  it("licence token, plan, heartbeat and checkout parse", async () => {
    const { api, f } = client(async (url) => {
      if (url.endsWith("/licence/token")) return json(200, { token: "a.b.c", publicKey: "AAAA", status: "trialing", expiresAt: ISO });
      if (url.endsWith("/plan")) return json(200, { profile: { ...profile, plan: "byok" } });
      if (url.endsWith("/heartbeat")) return json(200, { ok: true });
      if (url.endsWith("/checkout")) return json(200, { url: "http://localhost:8787/api/dev/checkout/x" });
      return json(404, { error: { code: "not_found", message: "nope" } });
    });
    expect((await api.licenceToken("a".repeat(64))).status).toBe("trialing");
    expect((await api.choosePlan("byok")).profile.plan).toBe("byok");
    await api.heartbeat({ deviceHash: "a".repeat(64), appVersion: "0.1.0", tasks: 3, failures: 1, localTasks: 2, byokTasks: 1 });
    const hb = JSON.parse(String(f.mock.calls[2][1]?.body));
    expect(Object.keys(hb).sort()).toEqual(["appVersion", "byokTasks", "deviceHash", "failures", "localTasks", "tasks"]);
    expect((await api.checkout()).url).toContain("checkout");
  });
});
