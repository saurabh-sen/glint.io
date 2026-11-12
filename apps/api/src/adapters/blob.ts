import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Short-lived download URLs for DMGs and models. Placeholder: HMAC-signed /api/dev/blob URLs. Later: GCS V4 signed URLs. */
export interface BlobSigner {
  signUrl(path: string, ttlSeconds: number): string;
}

export type BlobCheck = "ok" | "expired" | "invalid";

export class DevBlobSigner implements BlobSigner {
  constructor(
    private readonly apiUrl: string,
    private readonly secret: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private sig(path: string, expires: number) {
    return createHmac("sha256", this.secret).update(`${path}\n${expires}`).digest("hex");
  }

  signUrl(path: string, ttlSeconds: number) {
    const clean = path.replace(/^\/+/, "");
    const expires = Math.floor(this.now().getTime() / 1000) + ttlSeconds;
    return `${this.apiUrl}/api/dev/blob/${clean}?expires=${expires}&sig=${this.sig(clean, expires)}`;
  }

  check(path: string, expires: string | undefined, sig: string | undefined): BlobCheck {
    if (!expires || !sig || !/^\d+$/.test(expires)) return "invalid";
    const expected = Buffer.from(this.sig(path, Number(expires)), "hex");
    const given = Buffer.from(sig, "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "invalid";
    if (Number(expires) * 1000 < this.now().getTime()) return "expired";
    return "ok";
  }
}

/** Deterministic placeholder bytes for a blob path (so manifests can publish a matching sha256). */
export function placeholderBlob(path: string): Buffer {
  return Buffer.from(`GLINT DEV PLACEHOLDER\npath=${path}\nThis is not a real file. Real downloads come from GCS later.\n`);
}

export const sha256Hex = (b: Buffer) => createHash("sha256").update(b).digest("hex");
