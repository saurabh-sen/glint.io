import * as ed from "@noble/ed25519";
import { LICENCE_REFRESH_HOURS, LicenceClaims, type Plan } from "@glint/shared";

export type LicenceErrorCode = "malformed" | "bad_alg" | "bad_signature" | "bad_claims" | "expired" | "wrong_device";

export class LicenceError extends Error {
  constructor(
    readonly code: LicenceErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function base64UrlDecode(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new LicenceError("malformed", "invalid base64url");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return base64Decode(b64);
}

export function base64Decode(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const utf8 = new TextDecoder();
const enc = new TextEncoder();

/**
 * Verify a compact JWS (EdDSA / Ed25519) licence token.
 * `publicKeyB64` is standard base64 of the raw 32-byte key (as returned by POST /api/licence/token).
 * Checks: header alg = EdDSA, signature, claims schema, exp (with `now` in ms), and device match.
 */
export async function verifyLicenceToken(
  token: string,
  publicKeyB64: string,
  opts: { now: number; deviceHash?: string },
): Promise<LicenceClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new LicenceError("malformed", "token must have 3 parts");
  const [h, p, s] = parts;
  let header: { alg?: string };
  let payload: unknown;
  try {
    header = JSON.parse(utf8.decode(base64UrlDecode(h)));
    payload = JSON.parse(utf8.decode(base64UrlDecode(p)));
  } catch (e) {
    if (e instanceof LicenceError) throw e;
    throw new LicenceError("malformed", "token is not valid JSON");
  }
  if (header.alg !== "EdDSA") throw new LicenceError("bad_alg", `unexpected alg ${String(header.alg)}`);

  let pub: Uint8Array;
  try {
    pub = base64Decode(publicKeyB64);
  } catch {
    throw new LicenceError("malformed", "public key is not base64");
  }
  if (pub.length !== 32) throw new LicenceError("malformed", "public key must be 32 bytes");
  const sig = base64UrlDecode(s);
  if (sig.length !== 64) throw new LicenceError("bad_signature", "signature must be 64 bytes");

  let ok = false;
  try {
    ok = await ed.verifyAsync(sig, enc.encode(`${h}.${p}`), pub);
  } catch {
    ok = false;
  }
  if (!ok) throw new LicenceError("bad_signature", "signature does not verify");

  const parsed = LicenceClaims.safeParse(payload);
  if (!parsed.success) throw new LicenceError("bad_claims", "licence claims are invalid");
  const claims = parsed.data;
  if (claims.exp * 1000 <= opts.now) throw new LicenceError("expired", "licence token expired");
  if (opts.deviceHash && claims.device !== opts.deviceHash) throw new LicenceError("wrong_device", "licence is for another device");
  return claims;
}

/* ------------------------------------------------------------------ */
/* Entitlement: may this user run tasks right now?                      */
/* ------------------------------------------------------------------ */

export type Entitlement =
  | { ok: true; plan: Plan; reason: "byok" | "trialing" | "active"; trialEndsAt: string | null }
  | { ok: false; reason: "no_plan" | "no_licence" | "trial_expired" | "cancelled" };

export function entitlement(plan: Plan, claims: LicenceClaims | null, now: number): Entitlement {
  if (plan === "byok") return { ok: true, plan, reason: "byok", trialEndsAt: null };
  if (plan === "none") return { ok: false, reason: "no_plan" };
  if (!claims) return { ok: false, reason: "no_licence" };
  if (claims.status === "active") return { ok: true, plan, reason: "active", trialEndsAt: null };
  if (claims.status === "trialing") {
    if (claims.trialEndsAt && Date.parse(claims.trialEndsAt) <= now) return { ok: false, reason: "trial_expired" };
    return { ok: true, plan, reason: "trialing", trialEndsAt: claims.trialEndsAt };
  }
  if (claims.status === "cancelled") return { ok: false, reason: "cancelled" };
  return { ok: false, reason: "trial_expired" };
}

/* ------------------------------------------------------------------ */
/* Licence manager: fetch, verify, cache, refresh                       */
/* ------------------------------------------------------------------ */

export interface CachedLicence {
  token: string;
  publicKey: string;
  fetchedAt: number; // ms
}

export interface LicenceCache {
  load(): Promise<CachedLicence | null>;
  save(v: CachedLicence | null): Promise<void>;
}

export interface LicenceFetcher {
  licenceToken(deviceHash: string): Promise<{ token: string; publicKey: string }>;
}

export type LicenceState =
  | { kind: "valid"; claims: LicenceClaims; source: "network" | "cache"; offline: boolean }
  | { kind: "none"; offline: boolean; error: string };

export const REFRESH_MS = LICENCE_REFRESH_HOURS * 3600_000;

/**
 * - Uses the cached token if it verifies and is younger than 24 h.
 * - Otherwise fetches a fresh one; if the API is unreachable, falls back to the cached token until `exp`.
 * - The cached token is re-verified every time it is loaded (never trusted blindly).
 */
export class LicenceManager {
  constructor(
    private readonly api: LicenceFetcher,
    private readonly cache: LicenceCache,
    private readonly deviceHash: string,
    private readonly now: () => number = Date.now,
  ) {}

  private async verifyCached(): Promise<{ claims: LicenceClaims; fetchedAt: number } | null> {
    const c = await this.cache.load();
    if (!c) return null;
    try {
      const claims = await verifyLicenceToken(c.token, c.publicKey, { now: this.now(), deviceHash: this.deviceHash });
      return { claims, fetchedAt: c.fetchedAt };
    } catch {
      return null;
    }
  }

  async ensure(force = false): Promise<LicenceState> {
    const cached = await this.verifyCached();
    if (!force && cached && this.now() - cached.fetchedAt < REFRESH_MS) {
      return { kind: "valid", claims: cached.claims, source: "cache", offline: false };
    }
    try {
      const fresh = await this.api.licenceToken(this.deviceHash);
      const claims = await verifyLicenceToken(fresh.token, fresh.publicKey, { now: this.now(), deviceHash: this.deviceHash });
      await this.cache.save({ token: fresh.token, publicKey: fresh.publicKey, fetchedAt: this.now() });
      return { kind: "valid", claims, source: "network", offline: false };
    } catch (e) {
      const offline = isOfflineError(e);
      if (cached) return { kind: "valid", claims: cached.claims, source: "cache", offline };
      return { kind: "none", offline, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async clear(): Promise<void> {
    await this.cache.save(null);
  }
}

function isOfflineError(e: unknown): boolean {
  return typeof e === "object" && e !== null && "kind" in e && (e as { kind: unknown }).kind === "offline";
}
