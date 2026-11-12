import { Hono } from "hono";
import type { Ok, SubscriptionStatus } from "@glint/shared";
import type { WebhookEvent } from "../adapters/payments";
import type { Deps } from "../deps";
import { AppError, badRequest, notFound } from "../lib/errors";
import type { AppEnv } from "../lib/http";

const STATUS: Record<WebhookEvent["type"], SubscriptionStatus> = {
  "subscription.active": "active",
  "subscription.past_due": "past_due",
  "subscription.cancelled": "cancelled",
  "subscription.refunded": "refunded",
};

export function paymentsRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();
  const { store } = deps;

  r.post("/payments/webhook", async (c) => {
    const raw = await c.req.text();
    const v = await deps.payments.verifyWebhook(c.req.raw.headers, raw);
    if (!v.ok) {
      if (v.code === "invalid_signature") throw new AppError(401, "invalid_signature", "Webhook signature not valid");
      throw badRequest("validation_failed", "Webhook body not valid", v.details);
    }
    const event = v.event;
    if (await store.hasProcessedEvent(event.id)) return c.json<Ok>({ ok: true }); // idempotent replay
    const profile = await store.getProfile(event.userId);
    if (!profile) throw notFound("user_not_found", "No profile for event.userId");

    const fields = {
      status: STATUS[event.type],
      plan: event.plan,
      price: event.price,
      currency: event.currency,
      currentPeriodEnd: new Date(event.currentPeriodEnd).toISOString(),
    };
    const existing = await store.findSubscriptionByProviderId(event.providerSubscriptionId);
    if (existing) await store.updateSubscription(existing.id, fields);
    else {
      await store.insertSubscription({
        userId: profile.userId,
        provider: deps.config.paymentsDriver,
        providerSubscriptionId: event.providerSubscriptionId,
        createdAt: deps.now().toISOString(),
        ...fields,
      });
    }
    if (event.type === "subscription.active" && profile.plan !== "on_device") {
      await store.updateProfile(profile.userId, { plan: "on_device" });
    }
    await store.markEventProcessed(event.id); // only after the event was applied
    return c.json<Ok>({ ok: true });
  });

  return r;
}
