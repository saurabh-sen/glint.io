import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { DownloadQuery, ModelManifest, TokenQuery, UpdateInfo, UpdateQuery, WaitlistRequest, type ApiErrorCode, type Ok } from "@glint/shared";
import { placeholderBlob, sha256Hex } from "../adapters/blob";
import type { Deps } from "../deps";
import { leadIdFromUnsubscribeToken, sendConfirmation } from "../domain/emails";
import { badRequest, errorBody, notFound, validate } from "../lib/errors";
import { clientIp, esc, rateLimit, simplePage, wantsHtml, type AppEnv } from "../lib/http";
import { HOUR_MS } from "../lib/time";
import { randomBytes } from "node:crypto";

export const dmgPath = (version: string) => `releases/Glint_${version}_aarch64.dmg`;

const MODELS = [
  { id: "qwen-1.7b", name: "Qwen3 1.7B (Q4_K_M)", minRamGb: 8 },
  { id: "qwen-4b", name: "Qwen3 4B (Q4_K_M)", minRamGb: 16 },
  { id: "qwen-8b", name: "Qwen3 8B (Q4_K_M)", minRamGb: 24 },
];

export function publicRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();
  const { store, config } = deps;

  /** JSON for API clients, a tiny page when a browser follows an email link. */
  const respond = (c: Context, title: string, message: string, status: ContentfulStatusCode = 200, code: ApiErrorCode = "invalid_token") => {
    if (wantsHtml(c)) {
      return c.html(simplePage(title, `<p>${esc(message)}</p><p><a href="${esc(config.webOrigin)}">Back to Glint</a></p>`), status);
    }
    return status === 200 ? c.json<Ok>({ ok: true }) : c.json(errorBody(code, message), status);
  };

  r.post(
    "/waitlist",
    rateLimit({ max: config.waitlistRateLimit, windowMs: HOUR_MS, now: deps.now }),
    validate("json", WaitlistRequest),
    async (c) => {
      const body = c.req.valid("json");
      if (!(await deps.captcha.verify(body.turnstileToken, clientIp(c)))) throw badRequest("captcha_failed", "Captcha check failed");
      const email = body.email.toLowerCase();
      const existing = await store.findLeadByEmail(email);
      if (!existing) {
        const now = deps.now().toISOString();
        const lead = await store.insertLead({
          email,
          name: body.name || null,
          useCase: body.useCase || null,
          macChip: body.macChip || null,
          macRam: body.macRam ?? null,
          utmSource: body.utmSource ?? null,
          utmCampaign: body.utmCampaign ?? null,
          referrer: c.req.header("referer") ?? null,
          status: "pending",
          inviteCode: null,
          invitedAt: null,
          confirmToken: randomBytes(24).toString("base64url"),
          consentAt: now,
          createdAt: now,
        });
        await sendConfirmation(deps, lead);
      } else if (existing.status === "pending") {
        await sendConfirmation(deps, existing); // re-send, still the same response (no account enumeration)
      }
      return c.json<Ok>({ ok: true });
    },
  );

  r.get("/waitlist/confirm", validate("query", TokenQuery), async (c) => {
    const lead = await store.findLeadByConfirmToken(c.req.valid("query").token);
    if (!lead) return respond(c, "Link not valid", "This confirmation link is invalid or was replaced.", 400, "invalid_token");
    if (lead.status === "pending") await store.updateLead(lead.id, { status: "confirmed" });
    return respond(c, "You're confirmed", "Thanks! You're on the Glint beta waitlist. We'll email your invite.");
  });

  r.get("/waitlist/unsubscribe", validate("query", TokenQuery), async (c) => {
    const leadId = leadIdFromUnsubscribeToken(config.tokenSecret, c.req.valid("query").token);
    const lead = leadId ? await store.getLead(leadId) : null;
    if (!lead) return respond(c, "Link not valid", "This unsubscribe link is invalid.", 400, "invalid_token");
    if (lead.status !== "joined") await store.updateLead(lead.id, { status: "unsubscribed" });
    return respond(c, "Unsubscribed", "You won't get more waitlist emails from Glint.");
  });

  r.get("/download", validate("query", DownloadQuery), async (c) => {
    const lead = await store.findLeadByInviteCode(c.req.valid("query").code.trim());
    if (!lead || (lead.status !== "invited" && lead.status !== "joined")) throw notFound("invalid_code", "Unknown or inactive invite code");
    return c.redirect(deps.blob.signUrl(dmgPath(config.appLatestVersion), config.blobUrlTtlSeconds), 302);
  });

  r.get("/models/manifest", (c) => {
    const models = MODELS.map((m) => {
      const path = `models/${m.id}.gguf`;
      const bytes = placeholderBlob(path);
      return { ...m, sizeBytes: bytes.length, sha256: sha256Hex(bytes), url: deps.blob.signUrl(path, 24 * 3600) };
    });
    return c.json(ModelManifest.parse({ models }));
  });

  r.get("/updates/latest", validate("query", UpdateQuery), (c) => {
    const v = config.appLatestVersion;
    return c.json(
      UpdateInfo.parse({
        version: v,
        notes: `Glint ${v} (dev placeholder release)`,
        url: deps.blob.signUrl(`releases/Glint_${v}_aarch64.app.tar.gz`, 24 * 3600),
        signature: "dev-unsigned",
        pubDate: deps.now().toISOString(),
      }),
    );
  });

  return r;
}
