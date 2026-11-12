import { randomUUID } from "node:crypto";
import { PaymentsWebhookEvent } from "@glint/shared";
import type { z } from "zod";

export type WebhookEvent = z.infer<typeof PaymentsWebhookEvent>;
export type WebhookVerification = { ok: true; event: WebhookEvent } | { ok: false; code: "invalid_signature" | "validation_failed"; details?: unknown };

/** Checkout + webhook verification. Placeholder: local fake checkout page. Later: Dodo / Paddle. */
export interface Payments {
  createCheckout(input: { userId: string; email: string }): Promise<{ url: string }>;
  /** Gets the raw body so a real provider can check an HMAC over the exact bytes. */
  verifyWebhook(headers: Headers, rawBody: string): Promise<WebhookVerification>;
}

export type DevCheckoutSession = { id: string; userId: string; email: string; createdAt: number };

export const DEV_SIGNATURE_HEADER = "x-dev-signature";

export class DevPayments implements Payments {
  private sessions = new Map<string, DevCheckoutSession>();
  constructor(private readonly apiUrl: string) {}

  async createCheckout(input: { userId: string; email: string }) {
    const id = `cs_dev_${randomUUID()}`;
    this.sessions.set(id, { id, ...input, createdAt: Date.now() });
    return { url: `${this.apiUrl}/api/dev/checkout/${id}` };
  }

  getSession(id: string) {
    return this.sessions.get(id) ?? null;
  }

  async verifyWebhook(headers: Headers, rawBody: string): Promise<WebhookVerification> {
    if (headers.get(DEV_SIGNATURE_HEADER) !== "dev") return { ok: false, code: "invalid_signature" };
    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      return { ok: false, code: "validation_failed", details: "Body is not JSON" };
    }
    const parsed = PaymentsWebhookEvent.safeParse(json);
    if (!parsed.success) {
      return { ok: false, code: "validation_failed", details: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) };
    }
    return { ok: true, event: parsed.data };
  }
}
