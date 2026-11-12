import { z } from "zod";
import { LicenceStatus, Plan } from "./plans";
import { LeadStatus, MacRam } from "./waitlist";
import { AdminAction, CustomerDetail, CustomerSummary, Device, Lead, Profile, Timestamp } from "./entities";

/**
 * HTTP contract between the API (apps/api), the web frontend (apps/web) and the desktop app (apps/desktop).
 * Every request/response body is a zod schema here; the API validates with them and clients parse with them.
 *
 * Errors: non-2xx responses always use `ApiError`.
 * Auth: `Authorization: Bearer <id token>`. In Beta dev the token is a placeholder, see `DEV_TOKEN_PREFIX`.
 */

/** Error codes the API returns. Clients switch on these; `code` stays a string so new codes never break old clients. */
export const ApiErrorCode = z.enum([
  "validation_failed",
  "unauthorized",
  "forbidden",
  "not_found",
  "rate_limited",
  "internal_error",
  "http_error",
  "invalid_token",
  "invalid_signature",
  "captcha_failed",
  "link_expired",
  "not_pending",
  "lead_not_found",
  "invalid_code",
  "invalid_invite",
  "invite_required",
  "invite_already_used",
  "no_invite",
  "email_in_use",
  "user_not_found",
  "profile_not_found",
  "customer_not_found",
  "account_suspended",
  "account_deleted",
  "device_limit",
  "device_not_found",
  "device_not_registered",
  "device_revoked",
  "trial_already_used",
  "no_trial",
  "already_subscribed",
  "checkout_not_found",
  "confirm_email_mismatch",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const ApiError = z.object({
  error: z.object({
    code: z.string(), // one of ApiErrorCode
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;

export const Ok = z.object({ ok: z.literal(true) });
export type Ok = z.infer<typeof Ok>;

export const paginated = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    total: z.number().int().min(0),
  });

export const PageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(200).optional(),
});

/* ------------------------------------------------------------------ */
/* Placeholder auth (until Firebase is wired)                          */
/* ------------------------------------------------------------------ */

/**
 * Dev bearer token format: `dev:<uid>:<email>` or `dev:<uid>:<email>:admin`.
 * The API's placeholder AuthVerifier accepts these when AUTH_DRIVER=dev (the default).
 * Later the Firebase verifier replaces it with no change to clients except where the token comes from.
 */
export const DEV_TOKEN_PREFIX = "dev:";
/**
 * Placeholder identity: a stable, colon-free uid derived from the email. Web, desktop and the API seed all use this,
 * so the same email is the same user everywhere (as it will be with Firebase).
 */
export const devUidFromEmail = (email: string) => {
  const slug = email.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `dev-${slug || "user"}`;
};
export const devToken = (uid: string, email: string, admin = false) =>
  `${DEV_TOKEN_PREFIX}${uid}:${email}${admin ? ":admin" : ""}`;

/* ------------------------------------------------------------------ */
/* Public (landing page)                                               */
/* ------------------------------------------------------------------ */

// POST /api/waitlist            body WaitlistRequest  -> Ok   (see waitlist.ts)
// GET  /api/waitlist/confirm?token=     -> Ok | ApiError
// GET  /api/waitlist/unsubscribe?token= -> Ok | ApiError
export const TokenQuery = z.object({ token: z.string().min(1) });

// GET /api/download?code=<invite code> -> 302 to a short-lived signed DMG URL
export const DownloadQuery = z.object({ code: z.string().min(1) });

/* ------------------------------------------------------------------ */
/* Desktop app                                                         */
/* ------------------------------------------------------------------ */

// POST /api/session  (Bearer) body SessionRequest -> SessionResponse
// First call creates the profile; an invite code is required the first time.
export const SessionRequest = z.object({ inviteCode: z.string().optional() });
export const SessionResponse = z.object({ profile: Profile });
export type SessionResponse = z.infer<typeof SessionResponse>;

// GET /api/me (Bearer) -> SessionResponse

// POST /api/devices/register (Bearer)
export const DeviceRegisterRequest = z.object({
  deviceHash: z.string().min(16).max(128),
  macChip: z.string().max(50).optional(),
  ramGb: z.number().int().min(1).max(1024).optional(),
  osVersion: z.string().max(50).optional(),
  appVersion: z.string().max(50).optional(),
});
export const DeviceRegisterResponse = z.object({ device: Device });

// POST /api/plan (Bearer): choose or change plan at onboarding / settings
export const ChoosePlanRequest = z.object({ plan: Plan.exclude(["none"]) });
export const ChoosePlanResponse = z.object({ profile: Profile });

// POST /api/trial/start (Bearer): after the model download finishes
export const TrialStartRequest = z.object({ deviceHash: z.string().min(16).max(128) });
export const TrialStartResponse = z.object({ trialEndsAt: Timestamp });

// POST /api/licence/token (Bearer)
export const LicenceTokenRequest = z.object({ deviceHash: z.string().min(16).max(128) });
export const LicenceTokenResponse = z.object({
  token: z.string(), // compact JWS, EdDSA (placeholder signer in dev), claims = LicenceClaims
  publicKey: z.string(), // base64 raw Ed25519 public key (dev convenience; the app ships the prod key)
  status: LicenceStatus,
  expiresAt: Timestamp,
});
export type LicenceTokenResponse = z.infer<typeof LicenceTokenResponse>;

// POST /api/devices/heartbeat (Bearer): counts only, never content.
// Counts are deltas since the previous successful heartbeat; the API sums them into today's (UTC) usage row.
export const HeartbeatRequest = z.object({
  deviceHash: z.string().min(16).max(128),
  appVersion: z.string().max(50),
  modelTier: z.string().max(50).optional(),
  tasks: z.number().int().min(0),
  failures: z.number().int().min(0),
  localTasks: z.number().int().min(0),
  byokTasks: z.number().int().min(0),
});

// POST /api/checkout (Bearer) -> CheckoutResponse (placeholder payments returns a local fake URL)
export const CheckoutResponse = z.object({ url: z.string() });

// GET /api/models/manifest -> ModelManifest
export const ModelEntry = z.object({
  id: z.string(), // e.g. "qwen-4b"
  name: z.string(),
  minRamGb: z.number().int(),
  sizeBytes: z.number().int(),
  url: z.string(),
  sha256: z.string(),
});
export const ModelManifest = z.object({ models: z.array(ModelEntry) });
export type ModelManifest = z.infer<typeof ModelManifest>;

// GET /api/updates/latest?current=<semver> -> UpdateInfo (Tauri updater format, simplified)
export const UpdateQuery = z.object({ current: z.string().optional() });
export const UpdateInfo = z.object({
  version: z.string(),
  notes: z.string(),
  url: z.string(),
  signature: z.string(),
  pubDate: Timestamp,
});

/* ------------------------------------------------------------------ */
/* Payments webhook                                                    */
/* ------------------------------------------------------------------ */

// POST /api/payments/webhook  (signature header checked by the payments adapter; placeholder accepts `x-dev-signature: dev`)
export const PaymentsWebhookEvent = z.object({
  id: z.string(),
  type: z.enum(["subscription.active", "subscription.past_due", "subscription.cancelled", "subscription.refunded"]),
  userId: z.string(),
  providerSubscriptionId: z.string(),
  plan: z.string(),
  price: z.number().int(),
  currency: z.string(),
  currentPeriodEnd: Timestamp,
});

/* ------------------------------------------------------------------ */
/* Admin (Bearer + admin role)                                          */
/* ------------------------------------------------------------------ */

// GET /api/admin/stats -> DashboardStats

// GET /api/admin/leads?status=&q=&page=&pageSize= -> LeadPage
export const LeadListQuery = PageQuery.extend({
  status: LeadStatus.optional(),
  macRam: MacRam.optional(),
  since: z.enum(["today", "week"]).optional(), // created today / in the last 7 days (dashboard card links)
});
export type LeadListQuery = z.infer<typeof LeadListQuery>;
export const LeadPage = paginated(Lead);
export type LeadPage = z.infer<typeof LeadPage>;

// POST /api/admin/leads/invite: either specific leads or the next N confirmed leads (oldest first)
export const InviteRequest = z.union([
  z.object({ leadIds: z.array(z.string()).min(1).max(100) }),
  z.object({ count: z.number().int().min(1).max(100) }),
]);
export type InviteRequest = z.infer<typeof InviteRequest>;
export const InviteResponse = z.object({ invited: z.array(Lead) });
export type InviteResponse = z.infer<typeof InviteResponse>;

// POST /api/admin/leads/:id/resend-confirmation -> Ok

export const CustomerFilter = z.enum([
  "all",
  "trialing",
  "ending_soon",
  "expired",
  "paid",
  "cancelled",
  "byok",
  "inactive_7d",
  "suspended",
]);
export type CustomerFilter = z.infer<typeof CustomerFilter>;

// GET /api/admin/customers?filter=&q=&page= -> CustomerPage
export const CustomerListQuery = PageQuery.extend({ filter: CustomerFilter.default("all") });
export type CustomerListQuery = z.infer<typeof CustomerListQuery>;
export const CustomerPage = paginated(CustomerSummary);
export type CustomerPage = z.infer<typeof CustomerPage>;

// GET /api/admin/customers/:userId -> CustomerDetail

// POST /api/admin/customers/:userId/actions -> CustomerDetail (the updated customer)
export const CustomerActionRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("extend_trial"), days: z.number().int().min(1).max(90), reason: z.string().min(3) }),
  z.object({ action: z.literal("reset_trial"), reason: z.string().min(3) }),
  z.object({ action: z.literal("grant_comp"), until: Timestamp, reason: z.string().min(3) }),
  z.object({ action: z.literal("change_plan"), plan: Plan.exclude(["none"]), reason: z.string().min(3) }),
  z.object({ action: z.literal("revoke_device"), deviceId: z.string(), reason: z.string().min(3) }),
  z.object({ action: z.literal("suspend"), reason: z.string().min(3) }),
  z.object({ action: z.literal("unsuspend"), reason: z.string().min(3) }),
  z.object({
    action: z.literal("resend_email"),
    template: z.enum(["invite", "welcome", "magic_link"]),
    reason: z.string().optional(), // recorded in the audit log when given
  }),
  z.object({ action: z.literal("delete"), confirmEmail: z.string(), reason: z.string().min(3) }),
]);
export type CustomerActionRequest = z.infer<typeof CustomerActionRequest>;
export type CustomerAction = CustomerActionRequest["action"];

// POST /api/admin/customers/:userId/notes -> CustomerDetail
export const AddNoteRequest = z.object({ text: z.string().trim().min(1).max(2000) });

// GET /api/admin/customers/:userId/export -> JSON of everything stored for that user (DPDP/GDPR)

// GET /api/admin/audit?page= -> AuditPage
export const AuditPage = paginated(AdminAction);
export type AuditPage = z.infer<typeof AuditPage>;

/* ------------------------------------------------------------------ */
/* Dev-only: placeholder outbox (emails "sent" by the console mailer)   */
/* ------------------------------------------------------------------ */

// GET /api/dev/outbox -> { emails: DevEmail[] }   (only when NODE_ENV !== "production")
export const DevEmail = z.object({
  id: z.string(),
  to: z.string(),
  template: z.string(),
  subject: z.string(),
  links: z.array(z.string()), // e.g. confirm / download URLs, so tests can follow them
  createdAt: Timestamp,
});
export type DevEmail = z.infer<typeof DevEmail>;

export const DevOutboxResponse = z.object({ emails: z.array(DevEmail) });
export type DevOutboxResponse = z.infer<typeof DevOutboxResponse>;

export type { CustomerDetail, CustomerSummary };
