import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { LicenceClaims } from "@glint/shared";
import { LicenceError, LicenceManager, entitlement, verifyLicenceToken, type CachedLicence } from "./licence";
import { ApiRequestError } from "./apiClient";

const DEVICE = "a".repeat(64);
const NOW = Date.parse("2026-11-07T10:00:00Z");

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function keys() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string };
  const publicKeyB64 = Buffer.from(jwk.x, "base64url").toString("base64"); // standard base64 of raw 32 bytes
  return { privateKey, publicKeyB64 };
}

function claims(over: Partial<LicenceClaims> = {}): LicenceClaims {
  return {
    sub: "u1",
    device: DEVICE,
    plan: "on_device",
    status: "trialing",
    trialEndsAt: "2026-11-14T10:00:00Z",
    features: ["local"],
    iat: Math.floor(NOW / 1000),
    exp: Math.floor(NOW / 1000) + 7 * 86400,
    ...over,
  };
}

function signToken(privateKey: KeyObject, payload: unknown, header: object = { alg: "EdDSA", typ: "JWT" }) {
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const s = sign(null, Buffer.from(`${h}.${p}`), privateKey);
  return `${h}.${p}.${b64url(s)}`;
}

describe("verifyLicenceToken", () => {
  const { privateKey, publicKeyB64 } = keys();

  it("accepts a valid EdDSA token signed with node:crypto", async () => {
    const tok = signToken(privateKey, claims());
    const c = await verifyLicenceToken(tok, publicKeyB64, { now: NOW, deviceHash: DEVICE });
    expect(c.sub).toBe("u1");
    expect(c.status).toBe("trialing");
  });

  const rejects = async (tok: string, code: string, opts: { now?: number; key?: string; device?: string } = {}) => {
    await expect(
      verifyLicenceToken(tok, opts.key ?? publicKeyB64, { now: opts.now ?? NOW, deviceHash: opts.device ?? DEVICE }),
    ).rejects.toMatchObject({ code });
  };

  it("rejects a tampered payload", async () => {
    const tok = signToken(privateKey, claims());
    const [h, , s] = tok.split(".");
    const forged = b64url(JSON.stringify(claims({ status: "active", plan: "on_device" })));
    await rejects(`${h}.${forged}.${s}`, "bad_signature");
  });

  it("rejects a tampered signature", async () => {
    const tok = signToken(privateKey, claims());
    const [h, p, s] = tok.split(".");
    const sig = Buffer.from(s, "base64url");
    sig[0] ^= 0xff;
    await rejects(`${h}.${p}.${b64url(sig)}`, "bad_signature");
  });

  it("rejects a token signed by another key", async () => {
    const other = keys();
    await rejects(signToken(other.privateKey, claims()), "bad_signature");
  });

  it("rejects expired tokens", async () => {
    const tok = signToken(privateKey, claims({ exp: Math.floor(NOW / 1000) - 1 }));
    await rejects(tok, "expired");
  });

  it("rejects tokens for another device", async () => {
    await rejects(signToken(privateKey, claims({ device: "b".repeat(64) })), "wrong_device");
  });

  it("rejects alg confusion and malformed input", async () => {
    await rejects(signToken(privateKey, claims(), { alg: "none" }), "bad_alg");
    await rejects(signToken(privateKey, claims(), { alg: "HS256" }), "bad_alg");
    await rejects("a.b", "malformed");
    await rejects("!!.!!.!!", "malformed");
    await rejects(signToken(privateKey, claims()), "malformed", { key: "AAAA" });
  });

  it("rejects claims that don't match the schema", async () => {
    await rejects(signToken(privateKey, { sub: "u1", exp: 9999999999 }), "bad_claims");
  });

  it("LicenceError is an Error", () => {
    expect(new LicenceError("expired", "x")).toBeInstanceOf(Error);
  });
});

describe("entitlement", () => {
  it("BYOK is always allowed, none is not", () => {
    expect(entitlement("byok", null, NOW).ok).toBe(true);
    expect(entitlement("none", null, NOW)).toMatchObject({ ok: false, reason: "no_plan" });
  });
  it("on-device needs a trialing/active licence", () => {
    expect(entitlement("on_device", null, NOW)).toMatchObject({ ok: false, reason: "no_licence" });
    expect(entitlement("on_device", claims(), NOW)).toMatchObject({ ok: true, reason: "trialing" });
    expect(entitlement("on_device", claims({ status: "active", trialEndsAt: null }), NOW)).toMatchObject({ ok: true });
    expect(entitlement("on_device", claims({ trialEndsAt: "2026-11-07T09:59:59Z" }), NOW)).toMatchObject({ ok: false, reason: "trial_expired" });
    expect(entitlement("on_device", claims({ status: "expired" }), NOW)).toMatchObject({ ok: false, reason: "trial_expired" });
    expect(entitlement("on_device", claims({ status: "cancelled" }), NOW)).toMatchObject({ ok: false, reason: "cancelled" });
  });
});

describe("LicenceManager", () => {
  const { privateKey, publicKeyB64 } = keys();
  const memCache = (initial: CachedLicence | null = null) => {
    let v = initial;
    return { load: async () => v, save: async (n: CachedLicence | null) => void (v = n), peek: () => v };
  };

  it("fetches, verifies and caches", async () => {
    const cache = memCache();
    let calls = 0;
    const api = { licenceToken: async () => (calls++, { token: signToken(privateKey, claims()), publicKey: publicKeyB64 }) };
    const m = new LicenceManager(api, cache, DEVICE, () => NOW);
    const s = await m.ensure();
    expect(s).toMatchObject({ kind: "valid", source: "network" });
    expect(cache.peek()?.fetchedAt).toBe(NOW);
    // second call within 24h uses the cache
    expect(await m.ensure()).toMatchObject({ kind: "valid", source: "cache" });
    expect(calls).toBe(1);
  });

  it("refreshes after 24 h and falls back to cache when offline", async () => {
    const cache = memCache({ token: signToken(privateKey, claims()), publicKey: publicKeyB64, fetchedAt: NOW - 25 * 3600_000 });
    const api = {
      licenceToken: async (): Promise<{ token: string; publicKey: string }> => {
        throw new ApiRequestError("offline", "fetch failed");
      },
    };
    const m = new LicenceManager(api, cache, DEVICE, () => NOW);
    expect(await m.ensure()).toMatchObject({ kind: "valid", source: "cache", offline: true });
  });

  it("does not trust a tampered cache", async () => {
    const good = signToken(privateKey, claims());
    const [h, , s] = good.split(".");
    const bad = `${h}.${b64url(JSON.stringify(claims({ status: "active" })))}.${s}`;
    const cache = memCache({ token: bad, publicKey: publicKeyB64, fetchedAt: NOW });
    const api = {
      licenceToken: async (): Promise<{ token: string; publicKey: string }> => {
        throw new ApiRequestError("offline", "down");
      },
    };
    const m = new LicenceManager(api, cache, DEVICE, () => NOW);
    expect(await m.ensure()).toMatchObject({ kind: "none", offline: true });
  });

  it("rejects an invalid token from the network", async () => {
    const other = keys();
    const cache = memCache();
    const api = { licenceToken: async () => ({ token: signToken(other.privateKey, claims()), publicKey: publicKeyB64 }) };
    const m = new LicenceManager(api, cache, DEVICE, () => NOW);
    expect(await m.ensure()).toMatchObject({ kind: "none", offline: false });
    expect(cache.peek()).toBeNull();
  });
});
