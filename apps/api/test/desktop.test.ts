import { verify } from "node:crypto";
import {
  ChoosePlanResponse,
  CheckoutResponse,
  CustomerDetail,
  DeviceRegisterResponse,
  LeadPage,
  LicenceClaims,
  LicenceTokenResponse,
  ModelManifest,
  Ok,
  SessionResponse,
  TrialStartResponse,
  UpdateInfo,
  devToken,
} from "@glint/shared";
import { describe, expect, it } from "vitest";
import { placeholderBlob, sha256Hex } from "../src/adapters/blob";
import { ED25519_SPKI_PREFIX, publicKeyFromRaw } from "../src/adapters/licence";
import { DAY_MS } from "../src/lib/time";
import { ADMIN, expectError, hash, makeApp } from "./helpers";

type T = Awaited<ReturnType<typeof makeApp>>;

async function licence(t: T, token: string, deviceHash: string) {
  const r = await t.req("POST", "/api/licence/token", { token, body: { deviceHash } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const res = LicenceTokenResponse.parse(r.json);
  // Verify exactly as the desktop app would: raw base64 key + compact JWS.
  const [h, p, s] = res.token.split(".") as [string, string, string];
  expect(JSON.parse(Buffer.from(h, "base64url").toString()).alg).toBe("EdDSA");
  const raw = Buffer.from(res.publicKey, "base64");
  expect(raw.length).toBe(32);
  const key = publicKeyFromRaw(res.publicKey);
  expect(Buffer.concat([ED25519_SPKI_PREFIX, raw]).length).toBe(44);
  expect(verify(null, Buffer.from(`${h}.${p}`), key, Buffer.from(s, "base64url"))).toBe(true);
  const claims = LicenceClaims.parse(JSON.parse(Buffer.from(p, "base64url").toString()));
  expect(claims.status).toBe(res.status);
  expect(new Date(claims.exp * 1000).toISOString()).toBe(res.expiresAt);
  return { res, claims };
}

const action = (t: T, uid: string, body: unknown) => t.req("POST", `/api/admin/customers/${uid}/actions`, { token: ADMIN, body });

describe("session", () => {
  it("requires auth", async () => {
    const t = await makeApp();
    expectError(await t.req("POST", "/api/session", { body: {} }), 401, "unauthorized");
    expectError(await t.req("POST", "/api/session", { token: "garbage", body: {} }), 401, "unauthorized");
  });

  it("requires an invite code the first time, creates the profile and marks the lead joined", async () => {
    const t = await makeApp();
    const token = devToken("u1", "u1@example.com");
    expectError(await t.req("POST", "/api/session", { token, body: {} }), 403, "invite_required");
    expectError(await t.req("POST", "/api/session", { token, body: { inviteCode: "GLINT-BAD" } }), 403, "invalid_invite");
    expectError(await t.req("GET", "/api/me", { token }), 404, "profile_not_found");

    const { code, leadId } = await t.invitedLead("u1@example.com");
    const r = await t.req("POST", "/api/session", { token, body: { inviteCode: code } });
    const { profile } = SessionResponse.parse(r.json);
    expect(profile).toMatchObject({ userId: "u1", email: "u1@example.com", leadId, plan: "none", role: "user", status: "active" });
    const lead = LeadPage.parse((await t.req("GET", "/api/admin/leads?q=u1@", { token: ADMIN })).json).items[0];
    expect(lead?.status).toBe("joined");
    expect((await t.outbox("u1@example.com")).some((e) => e.template === "welcome")).toBe(true);

    // Second call: no code needed. /me works.
    expect(SessionResponse.parse((await t.req("POST", "/api/session", { token, body: {} })).json).profile.userId).toBe("u1");
    expect(SessionResponse.parse((await t.req("GET", "/api/me", { token })).json).profile.userId).toBe("u1");
    // Same code for a different account is refused.
    expectError(await t.req("POST", "/api/session", { token: devToken("u2", "u2@example.com"), body: { inviteCode: code } }), 409, "invite_already_used");
  });

  it("lets admins in without an invite code", async () => {
    const t = await makeApp();
    const r = await t.req("POST", "/api/session", { token: devToken("a9", "a9@glint.dev", true), body: {} });
    expect(SessionResponse.parse(r.json).profile.role).toBe("admin");
  });
});

describe("devices", () => {
  it("registers devices, re-registers idempotently and enforces the 2-device limit", async () => {
    const t = await makeApp();
    const { token, deviceHash } = await t.onboardedUser("d1", "d1@example.com");
    const again = DeviceRegisterResponse.parse(
      (await t.req("POST", "/api/devices/register", { token, body: { deviceHash, macChip: "M3", ramGb: 16, appVersion: "0.1.0" } })).json,
    );
    expect(again.device).toMatchObject({ userId: "d1", deviceHash, macChip: "M3", ramGb: 16, revoked: false, trialUsed: false });
    expect((await t.req("POST", "/api/devices/register", { token, body: { deviceHash: hash("d1-second") } })).status).toBe(200);
    const third = await t.req("POST", "/api/devices/register", { token, body: { deviceHash: hash("d1-third") } });
    expectError(third, 409, "device_limit");

    // Revoking one frees a slot; the revoked device itself is refused.
    await action(t, "d1", { action: "revoke_device", deviceId: again.device.id, reason: "lost laptop" });
    expect((await t.req("POST", "/api/devices/register", { token, body: { deviceHash: hash("d1-third") } })).status).toBe(200);
    expectError(await t.req("POST", "/api/devices/register", { token, body: { deviceHash } }), 403, "device_revoked");
    expectError(await t.req("POST", "/api/licence/token", { token, body: { deviceHash } }), 403, "device_revoked");
  });

  it("validates device hashes", async () => {
    const t = await makeApp();
    const { token } = await t.onboardedUser("d2", "d2@example.com");
    expectError(await t.req("POST", "/api/devices/register", { token, body: { deviceHash: "short" } }), 400, "validation_failed");
  });

  it("records heartbeats as usage", async () => {
    const t = await makeApp();
    const { token, deviceHash } = await t.onboardedUser("hb", "hb@example.com");
    const body = { deviceHash, appVersion: "0.1.1", modelTier: "qwen-4b", tasks: 5, failures: 1, localTasks: 4, byokTasks: 1 };
    expect(Ok.parse((await t.req("POST", "/api/devices/heartbeat", { token, body })).json).ok).toBe(true);
    await t.req("POST", "/api/devices/heartbeat", { token, body });
    const detail = CustomerDetail.parse((await t.req("GET", "/api/admin/customers/hb", { token: ADMIN })).json);
    expect(detail.usage.at(-1)).toMatchObject({ tasks: 10, failures: 2, localTasks: 8, byokTasks: 2 });
    expect(detail.customer).toMatchObject({ tasks7d: 10, appVersion: "0.1.1", deviceCount: 1 });
    expectError(await t.req("POST", "/api/devices/heartbeat", { token, body: { ...body, deviceHash: hash("other") } }), 404, "device_not_registered");
  });
});

describe("plan, trial, licence", () => {
  it("chooses a plan", async () => {
    const t = await makeApp();
    const { token } = await t.onboardedUser("p1", "p1@example.com");
    expect(ChoosePlanResponse.parse((await t.req("POST", "/api/plan", { token, body: { plan: "byok" } })).json).profile.plan).toBe("byok");
    expectError(await t.req("POST", "/api/plan", { token, body: { plan: "none" } }), 400, "validation_failed");
  });

  it("starts one trial per account and per device hash", async () => {
    const t = await makeApp();
    const a = await t.onboardedUser("ta", "ta@example.com", hash("shared-mac"));
    expectError(await t.req("POST", "/api/trial/start", { token: a.token, body: { deviceHash: hash("unregistered") } }), 404, "device_not_registered");
    const start = TrialStartResponse.parse((await t.req("POST", "/api/trial/start", { token: a.token, body: { deviceHash: a.deviceHash } })).json);
    expect(Date.parse(start.trialEndsAt) - t.clock.now().getTime()).toBe(7 * DAY_MS);
    expectError(await t.req("POST", "/api/trial/start", { token: a.token, body: { deviceHash: a.deviceHash } }), 409, "trial_already_used");

    // Different account, same Mac: registration works, trial does not.
    const b = await t.onboardedUser("tb", "tb@example.com", hash("shared-mac"));
    const reg = DeviceRegisterResponse.parse((await t.req("POST", "/api/devices/register", { token: b.token, body: { deviceHash: b.deviceHash } })).json);
    expect(reg.device.trialUsed).toBe(true);
    const blocked = await t.req("POST", "/api/trial/start", { token: b.token, body: { deviceHash: b.deviceHash } });
    expectError(blocked, 409, "trial_already_used");
  });

  it("issues verifiable licence tokens with the right status (none, trialing, expired, paid, comp, byok, suspended)", async () => {
    const t = await makeApp();
    const { token, deviceHash } = await t.onboardedUser("lic", "lic@example.com");

    let l = await licence(t, token, deviceHash);
    expect(l.claims).toMatchObject({ sub: "lic", device: deviceHash, plan: "none", status: "none", features: [], trialEndsAt: null });
    expect(l.claims.exp - l.claims.iat).toBe(7 * 86400);

    await t.req("POST", "/api/plan", { token, body: { plan: "on_device" } });
    await t.req("POST", "/api/trial/start", { token, body: { deviceHash } });
    l = await licence(t, token, deviceHash);
    expect(l.claims).toMatchObject({ plan: "on_device", status: "trialing", features: ["local", "byok"] });
    expect(l.claims.trialEndsAt).not.toBeNull();

    t.clock.advance(8 * DAY_MS);
    l = await licence(t, token, deviceHash);
    expect(l.claims).toMatchObject({ status: "expired", features: [] });

    await action(t, "lic", { action: "grant_comp", until: new Date(t.clock.now().getTime() + 30 * DAY_MS).toISOString(), reason: "design partner" });
    expect((await licence(t, token, deviceHash)).claims.status).toBe("active");
    t.clock.advance(31 * DAY_MS);
    expect((await licence(t, token, deviceHash)).claims.status).toBe("expired");

    await t.req("POST", "/api/plan", { token, body: { plan: "byok" } });
    l = await licence(t, token, deviceHash);
    expect(l.claims).toMatchObject({ plan: "byok", status: "none", features: ["byok"] });

    await action(t, "lic", { action: "suspend", reason: "chargeback" });
    expectError(await t.req("POST", "/api/licence/token", { token, body: { deviceHash } }), 403, "account_suspended");
    expectError(await t.req("POST", "/api/trial/start", { token, body: { deviceHash } }), 403, "account_suspended");
    await action(t, "lic", { action: "unsuspend", reason: "resolved" });
    expect((await licence(t, token, deviceHash)).res.status).toBe("none");
  });

  it("uses LICENCE_SIGNING_KEY when provided", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const spki = publicKey.export({ format: "der", type: "spki" });
    const t = await makeApp({ config: { licenceSigningKey: pkcs8 } });
    const { token, deviceHash } = await t.onboardedUser("k1", "k1@example.com");
    const l = await licence(t, token, deviceHash);
    expect(l.res.publicKey).toBe(spki.subarray(12).toString("base64"));
  });
});

describe("checkout → webhook", () => {
  it("activates a subscription via the dev checkout page and webhook, idempotently", async () => {
    const t = await makeApp();
    const { token, deviceHash } = await t.onboardedUser("pay", "pay@example.com");
    await t.req("POST", "/api/plan", { token, body: { plan: "byok" } });
    const { url } = CheckoutResponse.parse((await t.req("POST", "/api/checkout", { token })).json);
    const page = await t.req("GET", url);
    expect(page.status).toBe(200);
    expect(page.text).toContain("Pay (dev)");
    const event = JSON.parse(/const EVENT = (.+);/.exec(page.text)![1]!);
    expect(event).toMatchObject({ type: "subscription.active", userId: "pay" });

    expectError(await t.req("POST", "/api/payments/webhook", { body: event }), 401, "invalid_signature");
    expectError(await t.req("POST", "/api/payments/webhook", { body: { id: "x" }, headers: { "x-dev-signature": "dev" } }), 400, "validation_failed");

    const sig = { "x-dev-signature": "dev" };
    expect(Ok.parse((await t.req("POST", "/api/payments/webhook", { body: event, headers: sig })).json).ok).toBe(true);
    let detail = CustomerDetail.parse((await t.req("GET", "/api/admin/customers/pay", { token: ADMIN })).json);
    expect(detail.subscriptions).toHaveLength(1);
    expect(detail.customer).toMatchObject({ plan: "on_device", subscriptionStatus: "active", licenceStatus: "active" });
    expect((await licence(t, token, deviceHash)).claims).toMatchObject({ status: "active", features: ["local", "byok"] });
    expectError(await t.req("POST", "/api/checkout", { token }), 409, "already_subscribed");

    // Replaying the same event id is a no-op, even after a later cancellation.
    const cancel = { ...event, id: `${event.id}-cancel`, type: "subscription.cancelled" };
    await t.req("POST", "/api/payments/webhook", { body: cancel, headers: sig });
    expect(Ok.parse((await t.req("POST", "/api/payments/webhook", { body: event, headers: sig })).json).ok).toBe(true);
    detail = CustomerDetail.parse((await t.req("GET", "/api/admin/customers/pay", { token: ADMIN })).json);
    expect(detail.subscriptions).toHaveLength(1);
    expect(detail.subscriptions[0]?.status).toBe("cancelled");
    expect((await licence(t, token, deviceHash)).claims.status).toBe("cancelled");
  });
});

describe("models and updates", () => {
  it("serves a model manifest whose urls download bytes matching sha256", async () => {
    const t = await makeApp();
    const m = ModelManifest.parse((await t.req("GET", "/api/models/manifest")).json);
    expect(m.models.length).toBeGreaterThan(0);
    const first = m.models[0]!;
    const blob = await t.req("GET", first.url);
    expect(blob.status).toBe(200);
    expect(sha256Hex(Buffer.from(blob.text))).toBe(first.sha256);
    expect(placeholderBlob(`models/${first.id}.gguf`).length).toBe(first.sizeBytes);
  });

  it("serves update info", async () => {
    const t = await makeApp();
    expect(UpdateInfo.parse((await t.req("GET", "/api/updates/latest?current=0.0.9")).json).version).toBe("0.1.0");
  });
});
