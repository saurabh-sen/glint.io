import type { Context, MiddlewareHandler } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Profile } from "@glint/shared";
import type { AuthUser } from "../adapters/auth";
import type { Deps } from "../deps";
import { AppError, forbidden, notFound, unauthorized } from "./errors";

export type AppEnv = { Variables: { user: AuthUser; profile: Profile } };

export function clientIp(c: Context): string {
  const fwd = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
  if (fwd) return fwd;
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown"; // app.request() in tests has no socket
  }
}

export const newProfile = (user: AuthUser, role: Profile["role"], leadId: string | null, now: Date): Profile => ({
  userId: user.uid,
  email: user.email,
  leadId,
  plan: "none",
  role,
  status: "active",
  trialStartedAt: null,
  trialEndsAt: null,
  trialExtendedDays: 0,
  compUntil: null,
  createdAt: now.toISOString(),
});

/** Bearer auth → c.var.user. */
export const requireUser =
  (deps: Deps): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const m = /^Bearer\s+(.+)$/i.exec(header);
    if (!m?.[1]) throw unauthorized();
    const user = await deps.auth.verify(m[1].trim());
    if (!user) throw unauthorized("Invalid bearer token");
    c.set("user", user);
    await next();
  };

/** Bearer auth + existing, non-deleted profile → c.var.profile. */
export const requireProfile =
  (deps: Deps): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const profile = await deps.store.getProfile(c.var.user.uid);
    if (!profile) throw notFound("profile_not_found", "No profile yet: call POST /api/session first");
    if (profile.status === "deleted") throw forbidden("account_deleted", "This account was deleted");
    c.set("profile", profile);
    await next();
  };

/** Admin token flag AND a profile with role=admin (auto-created for admin tokens). */
export const requireAdmin =
  (deps: Deps): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const user = c.var.user;
    if (!user.admin) throw forbidden("forbidden", "Admin access required");
    let profile = await deps.store.getProfile(user.uid);
    if (!profile) {
      if (await deps.store.findProfileByEmail(user.email)) throw new AppError(409, "email_in_use", "Email belongs to another account");
      profile = await deps.store.insertProfile(newProfile(user, "admin", null, deps.now()));
    }
    if (profile.role !== "admin" || profile.status !== "active") throw forbidden("forbidden", "Admin access required");
    c.set("profile", profile);
    await next();
  };

export const ensureNotSuspended = (profile: Profile) => {
  if (profile.status === "suspended") throw forbidden("account_suspended", "This account is suspended");
};

/** Fixed-window-ish sliding log rate limiter keyed by IP. max=0 disables. */
export function rateLimit(opts: { max: number; windowMs: number; now: () => Date }): MiddlewareHandler<AppEnv> {
  const hits = new Map<string, number[]>();
  return async (c, next) => {
    if (opts.max > 0) {
      const ip = clientIp(c);
      const t = opts.now().getTime();
      const recent = (hits.get(ip) ?? []).filter((h) => t - h < opts.windowMs);
      if (recent.length >= opts.max) {
        hits.set(ip, recent);
        throw new AppError(429, "rate_limited", "Too many requests, try again later");
      }
      recent.push(t);
      hits.set(ip, recent);
    }
    await next();
  };
}

export const wantsHtml = (c: Context) => {
  const accept = c.req.header("accept") ?? "";
  return accept.includes("text/html") && !accept.includes("application/json");
};

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export const simplePage = (title: string, body: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#111;background:#fafafa}
h1{font-size:1.4rem}button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:0;background:#111;color:#fff;cursor:pointer}
code{background:#eee;padding:.1rem .3rem;border-radius:.25rem}</style></head>
<body><h1>${esc(title)}</h1>${body}</body></html>`;

export { esc };
