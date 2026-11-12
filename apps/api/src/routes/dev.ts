import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { DevOutboxResponse, PaymentsWebhookEvent } from "@glint/shared";
import { DevBlobSigner, placeholderBlob } from "../adapters/blob";
import { DEV_SIGNATURE_HEADER, DevPayments } from "../adapters/payments";
import type { Deps } from "../deps";
import { AppError, notFound } from "../lib/errors";
import { esc, simplePage, type AppEnv } from "../lib/http";
import { addDays } from "../lib/time";

/** Dev-only routes backing the placeholder adapters. Mounted only when NODE_ENV !== "production". */
export function devRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();

  r.get("/outbox", (c) => {
    const emails = deps.mailer.outbox?.() ?? [];
    return c.json(DevOutboxResponse.parse({ emails }));
  });

  r.get("/blob/*", (c) => {
    const signer = deps.blob;
    if (!(signer instanceof DevBlobSigner)) throw notFound("not_found", "Dev blob store is not active");
    const path = decodeURIComponent(c.req.path.replace(/^.*?\/dev\/blob\//, ""));
    const check = signer.check(path, c.req.query("expires"), c.req.query("sig"));
    if (check === "invalid") throw new AppError(403, "invalid_signature", "Signed URL not valid");
    if (check === "expired") throw new AppError(403, "link_expired", "Signed URL expired");
    const body = placeholderBlob(path);
    return c.body(new Uint8Array(body), 200, {
      "content-type": "application/octet-stream",
      "content-length": String(body.length),
      "content-disposition": `attachment; filename="${path.split("/").pop() ?? "file"}"`,
    });
  });

  r.get("/checkout/:id", (c) => {
    const payments = deps.payments;
    const session = payments instanceof DevPayments ? payments.getSession(c.req.param("id")) : null;
    if (!session) throw notFound("checkout_not_found", "Unknown checkout session");
    const { priceMinor, priceCurrency } = deps.config;
    const event = PaymentsWebhookEvent.parse({
      id: `evt_dev_${randomUUID()}`,
      type: "subscription.active",
      userId: session.userId,
      providerSubscriptionId: `sub_dev_${session.userId}`,
      plan: "on_device_monthly",
      price: priceMinor,
      currency: priceCurrency,
      currentPeriodEnd: addDays(deps.now(), 30).toISOString(),
    });
    const json = JSON.stringify(event).replace(/</g, "\\u003c");
    const price = `${(priceMinor / 100).toFixed(2)} ${priceCurrency}`;
    return c.html(
      simplePage(
        "Glint On-device (dev checkout)",
        `<p>Placeholder payments. No card is charged.</p>
<p>Account: <code>${esc(session.email)}</code><br>Plan: On-device, ${esc(price)} / month</p>
<p><button id="pay">Pay (dev)</button></p><p id="out"></p>
<script>
const EVENT = ${json};
document.getElementById("pay").onclick = async () => {
  const out = document.getElementById("out");
  const res = await fetch("/api/payments/webhook", {
    method: "POST",
    headers: { "content-type": "application/json", "${DEV_SIGNATURE_HEADER}": "dev" },
    body: JSON.stringify(EVENT),
  });
  out.textContent = res.ok ? "Payment complete. You can return to Glint." : "Payment failed: " + (await res.text());
};
</script>`,
      ),
    );
  });

  return r;
}
