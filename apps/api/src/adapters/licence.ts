import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { LicenceClaims } from "@glint/shared";

/** Signs licence tokens (compact JWS, alg EdDSA / Ed25519). Real crypto in every environment. */
export interface LicenceSigner {
  /** Standard base64 of the 32-byte raw Ed25519 public key. */
  readonly publicKeyBase64: string;
  sign(claims: LicenceClaims): string;
  verify(token: string): LicenceClaims | null;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
/** DER prefix that turns 32 raw Ed25519 public key bytes into SPKI. */
export const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export function publicKeyFromRaw(rawBase64: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(rawBase64, "base64")]), format: "der", type: "spki" });
}

/** Verifies a compact EdDSA JWS with a raw public key and returns its claims. */
export function verifyLicenceToken(token: string, publicKey: KeyObject): LicenceClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    if (header.alg !== "EdDSA") return null;
    if (!verify(null, Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url"))) return null;
    const claims = LicenceClaims.safeParse(JSON.parse(Buffer.from(p, "base64url").toString()));
    return claims.success ? claims.data : null;
  } catch {
    return null;
  }
}

export class Ed25519LicenceSigner implements LicenceSigner {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;
  readonly publicKeyBase64: string;

  /** @param key base64 PKCS8 DER or a PEM private key. Omit to generate an ephemeral dev key. */
  constructor(key?: string) {
    if (key) {
      this.privateKey = key.includes("-----BEGIN")
        ? createPrivateKey(key)
        : createPrivateKey({ key: Buffer.from(key, "base64"), format: "der", type: "pkcs8" });
      if (this.privateKey.asymmetricKeyType !== "ed25519") throw new Error("LICENCE_SIGNING_KEY must be an Ed25519 private key");
    } else {
      this.privateKey = generateKeyPairSync("ed25519").privateKey;
    }
    this.publicKey = createPublicKey(this.privateKey);
    const spki = this.publicKey.export({ format: "der", type: "spki" });
    this.publicKeyBase64 = spki.subarray(spki.length - 32).toString("base64");
  }

  sign(claims: LicenceClaims) {
    const header = b64url(JSON.stringify({ alg: "EdDSA", typ: "JWT" }));
    const payload = b64url(JSON.stringify(LicenceClaims.parse(claims)));
    const signature = sign(null, Buffer.from(`${header}.${payload}`), this.privateKey);
    return `${header}.${payload}.${b64url(signature)}`;
  }

  verify(token: string) {
    return verifyLicenceToken(token, this.publicKey);
  }
}
