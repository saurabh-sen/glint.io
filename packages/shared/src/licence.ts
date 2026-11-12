import { z } from "zod";
import { LicenceStatus, Plan } from "./plans";

/**
 * Claims inside the signed licence token returned by POST /api/licence/token.
 *
 * Token format: compact JWS `header.payload.signature`, each part base64url (no padding).
 * Header `{ "alg": "EdDSA", "typ": "JWT" }`; signature is Ed25519 over `header.payload`.
 * `iat` and `exp` are seconds since the epoch. The public key is the raw 32-byte Ed25519 key, base64-encoded.
 * The desktop app verifies the signature (pinning LICENCE_PUBLIC_KEY_PROD in production builds),
 * so it keeps working offline until `exp`.
 */
export const LicenceClaims = z.object({
  sub: z.string(), // Firebase UID
  device: z.string(), // salted SHA-256 of the hardware UUID
  plan: Plan,
  status: LicenceStatus,
  trialEndsAt: z.iso.datetime({ offset: true }).nullable(),
  features: z.array(z.string()),
  iat: z.number().int(),
  exp: z.number().int(),
});
export type LicenceClaims = z.infer<typeof LicenceClaims>;

export const LICENCE_TOKEN_TTL_DAYS = 7;
export const LICENCE_REFRESH_HOURS = 24;

/**
 * Production licence public key (base64, raw 32-byte Ed25519). Null until the production signing key exists;
 * while null, the app trusts the key returned by the API (dev only).
 */
export const LICENCE_PUBLIC_KEY_PROD: string | null = null;
