import { randomBytes } from "node:crypto";
import { Hono } from "hono";
import {
  AddNoteRequest,
  AdminAction,
  AuditPage,
  CustomerActionRequest,
  CustomerListQuery,
  CustomerPage,
  DashboardStats,
  type DailyPoint,
  InviteRequest,
  InviteResponse,
  Lead,
  LeadListQuery,
  LeadPage,
  PageQuery,
  type CustomerSummary,
  type Ok,
  type Profile,
} from "@glint/shared";
import type { LeadRow } from "../adapters/store";
import type { Deps } from "../deps";
import { customerDetail, customerSummary, licenceState, matchesFilter } from "../domain/customers";
import { sendConfirmation, sendInvite, sendMagicLink, sendWelcome } from "../domain/emails";
import { badRequest, conflict, notFound, validate } from "../lib/errors";
import { requireAdmin, requireUser, type AppEnv } from "../lib/http";
import { DAY_MS, HOUR_MS, addDays, dateKey, startOfUtcDay } from "../lib/time";

const toLead = (l: LeadRow) => Lead.parse(l); // strips private columns (confirm token, consent, referrer)
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function adminRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();
  const { store } = deps;
  r.use("*", requireUser(deps), requireAdmin(deps));

  async function newInviteCode() {
    for (;;) {
      const bytes = randomBytes(8);
      const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
      const code = `GLINT-${chars.slice(0, 4)}-${chars.slice(4)}`;
      if (!(await store.findLeadByInviteCode(code))) return code;
    }
  }

  async function loadCustomer(userId: string): Promise<Profile> {
    const p = await store.getProfile(userId);
    if (!p) throw notFound("customer_not_found", "No customer with that id");
    return p;
  }

  async function audit(adminId: string, action: string, targetUser: string | null, reason: string | null, before: unknown, after: unknown) {
    await store.insertAudit({
      adminId,
      action,
      targetUser,
      reason,
      payload: { before: before ?? null, after: after ?? null },
      createdAt: deps.now().toISOString(),
    });
  }

  /* ----------------------------- stats ----------------------------- */
  r.get("/stats", async (c) => {
    const now = deps.now();
    const t = now.getTime();
    const today = startOfUtcDay(now).toISOString();
    const weekAgo = addDays(now, -7).toISOString();
    const [leads, profiles, devices, subs, usage30] = await Promise.all([
      store.allLeads(),
      store.allProfiles(),
      store.allDevices(),
      store.allSubscriptions(),
      store.usageSince(dateKey(addDays(now, -29))),
    ]);
    const usage = usage30.filter((u) => u.date === dateKey(now));
    // Last 30 days including today, oldest first (UTC dates).
    const daily: DailyPoint[] = Array.from({ length: 30 }, (_, i) => {
      const date = dateKey(addDays(now, i - 29));
      const day = usage30.filter((u) => u.date === date);
      return {
        date,
        leads: leads.filter((l) => l.createdAt.slice(0, 10) === date).length,
        tasks: day.reduce((n, u) => n + u.tasks, 0),
        localTasks: day.reduce((n, u) => n + u.localTasks, 0),
        byokTasks: day.reduce((n, u) => n + u.byokTasks, 0),
      };
    });
    const customers = profiles.filter((p) => p.status !== "deleted" && p.role === "user");
    const subsByUser = new Map<string, typeof subs>();
    for (const s of [...subs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
      subsByUser.set(s.userId, [...(subsByUser.get(s.userId) ?? []), s]);
    }
    const states = customers.map((p) => ({ p, state: licenceState(p, subsByUser.get(p.userId) ?? [], now) }));
    const activeSubs = subs.filter((s) => s.status === "active");
    const paidUsers = new Set(activeSubs.map((s) => s.userId));
    const everTrialed = customers.filter((p) => p.trialStartedAt !== null);
    const withDevice = new Set(devices.map((d) => d.userId));
    const sum = (k: "tasks" | "failures" | "localTasks" | "byokTasks") => usage.reduce((n, u) => n + u[k], 0);
    const tasksToday = sum("tasks");
    const confirmedish = leads.filter((l) => l.status === "confirmed" || l.status === "invited" || l.status === "joined").length;

    return c.json(
      DashboardStats.parse({
        leadsToday: leads.filter((l) => l.createdAt >= today).length,
        leadsThisWeek: leads.filter((l) => l.createdAt >= weekAgo).length,
        leadsTotal: leads.length,
        confirmedRate: leads.length ? confirmedish / leads.length : 0,
        invited: leads.filter((l) => l.invitedAt !== null).length,
        installed: customers.filter((p) => withDevice.has(p.userId)).length,
        activeTrials: states.filter((s) => s.state.status === "trialing").length,
        trialsEndingIn48h: states.filter(
          (s) => s.state.status === "trialing" && s.p.trialEndsAt !== null && Date.parse(s.p.trialEndsAt) - t <= 48 * HOUR_MS,
        ).length,
        paidUsers: paidUsers.size,
        // Placeholder pricing is monthly; MRR = sum of active subscription prices in the configured currency.
        mrrMinor: activeSubs.filter((s) => (s.currency ?? deps.config.priceCurrency) === deps.config.priceCurrency).reduce((n, s) => n + (s.price ?? 0), 0),
        currency: deps.config.priceCurrency,
        trialToPaidRate: everTrialed.length ? everTrialed.filter((p) => paidUsers.has(p.userId)).length / everTrialed.length : 0,
        tasksToday,
        localTasksToday: sum("localTasks"),
        byokTasksToday: sum("byokTasks"),
        failureRateToday: tasksToday ? sum("failures") / tasksToday : 0,
        daily,
      }),
    );
  });

  /* ----------------------------- leads ----------------------------- */
  r.get("/leads", validate("query", LeadListQuery), async (c) => {
    const q = c.req.valid("query");
    const { items, total } = await store.listLeads({
      status: q.status,
      macRam: q.macRam,
      q: q.q,
      createdSince:
        q.since === "today" ? startOfUtcDay(deps.now()).toISOString() : q.since === "week" ? addDays(deps.now(), -7).toISOString() : undefined,
      offset: (q.page - 1) * q.pageSize,
      limit: q.pageSize,
    });
    return c.json(LeadPage.parse({ items: items.map(toLead), page: q.page, pageSize: q.pageSize, total }));
  });

  r.post("/leads/invite", validate("json", InviteRequest), async (c) => {
    const body = c.req.valid("json");
    let targets: LeadRow[];
    if ("leadIds" in body) {
      const found = await Promise.all(body.leadIds.map((id) => store.getLead(id)));
      const missing = body.leadIds.filter((_, i) => !found[i]);
      if (missing.length) throw notFound("lead_not_found", "Some leads do not exist", { missing });
      targets = (found as LeadRow[]).filter((l) => l.status !== "unsubscribed" && l.status !== "joined");
    } else {
      targets = (await store.allLeads())
        .filter((l) => l.status === "confirmed")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, body.count);
    }
    const now = deps.now().toISOString();
    const invited: LeadRow[] = [];
    for (const lead of targets) {
      const updated = await store.updateLead(lead.id, {
        status: "invited",
        inviteCode: lead.inviteCode ?? (await newInviteCode()),
        invitedAt: lead.invitedAt ?? now,
      });
      await sendInvite(deps, updated);
      invited.push(updated);
    }
    if (invited.length) {
      await audit(c.var.profile.userId, "invite", null, null, null, { leadIds: invited.map((l) => l.id) });
    }
    return c.json(InviteResponse.parse({ invited: invited.map(toLead) }));
  });

  r.post("/leads/:id/resend-confirmation", async (c) => {
    const lead = await store.getLead(c.req.param("id"));
    if (!lead) throw notFound("lead_not_found", "No lead with that id");
    if (lead.status !== "pending") throw conflict("not_pending", `Lead is ${lead.status}, not pending`);
    const withToken = lead.confirmToken ? lead : await store.updateLead(lead.id, { confirmToken: randomBytes(24).toString("base64url") });
    await sendConfirmation(deps, withToken);
    return c.json<Ok>({ ok: true });
  });

  /* --------------------------- customers --------------------------- */
  r.get("/customers", validate("query", CustomerListQuery), async (c) => {
    const q = c.req.valid("query");
    const now = deps.now();
    const needle = q.q?.toLowerCase();
    const profiles = (await store.allProfiles()).filter(
      (p) => p.status !== "deleted" && (!needle || p.email.toLowerCase().includes(needle) || p.userId.toLowerCase().includes(needle)),
    );
    const summaries: CustomerSummary[] = await Promise.all(profiles.map((p) => customerSummary(store, p, now)));
    const filtered = summaries.filter((s) => matchesFilter(s, q.filter, now));
    const start = (q.page - 1) * q.pageSize;
    return c.json(
      CustomerPage.parse({ items: filtered.slice(start, start + q.pageSize), page: q.page, pageSize: q.pageSize, total: filtered.length }),
    );
  });

  r.get("/customers/:userId", async (c) => {
    const profile = await loadCustomer(c.req.param("userId"));
    return c.json(await customerDetail(store, profile, deps.now()));
  });

  r.post("/customers/:userId/actions", validate("json", CustomerActionRequest), async (c) => {
    const body = c.req.valid("json");
    const adminId = c.var.profile.userId;
    const profile = await loadCustomer(c.req.param("userId"));
    if (profile.status === "deleted") throw conflict("account_deleted", "This account was deleted");
    const uid = profile.userId;
    const now = deps.now();
    const before = profile;
    let after: unknown;

    switch (body.action) {
      case "extend_trial": {
        if (!profile.trialEndsAt) throw conflict("no_trial", "This customer has not started a trial");
        const base = Math.max(Date.parse(profile.trialEndsAt), now.getTime());
        after = await store.updateProfile(uid, {
          trialEndsAt: new Date(base + body.days * DAY_MS).toISOString(),
          trialExtendedDays: profile.trialExtendedDays + body.days,
        });
        break;
      }
      case "reset_trial": {
        after = await store.updateProfile(uid, { trialStartedAt: null, trialEndsAt: null, trialExtendedDays: 0 });
        for (const d of await store.listDevices(uid)) if (d.trialUsed) await store.updateDevice(d.id, { trialUsed: false });
        break;
      }
      case "grant_comp":
        after = await store.updateProfile(uid, { compUntil: new Date(body.until).toISOString() });
        break;
      case "change_plan":
        after = await store.updateProfile(uid, { plan: body.plan });
        break;
      case "revoke_device": {
        const device = await store.getDevice(body.deviceId);
        if (!device || device.userId !== uid) throw notFound("device_not_found", "No such device for this customer");
        const updated = await store.updateDevice(device.id, { revoked: true });
        await audit(adminId, body.action, uid, body.reason, device, updated);
        return c.json(await customerDetail(store, await loadCustomer(uid), now));
      }
      case "suspend":
        after = await store.updateProfile(uid, { status: "suspended" });
        break;
      case "unsuspend":
        after = await store.updateProfile(uid, { status: "active" });
        break;
      case "resend_email": {
        if (body.template === "invite") {
          const lead = profile.leadId ? await store.getLead(profile.leadId) : null;
          if (!lead?.inviteCode) throw conflict("no_invite", "This customer has no invite code");
          await sendInvite(deps, lead);
        } else if (body.template === "welcome") await sendWelcome(deps, profile);
        else await sendMagicLink(deps, profile);
        await audit(adminId, body.action, uid, body.reason ?? null, null, { template: body.template });
        return c.json(await customerDetail(store, profile, now));
      }
      case "delete": {
        if (body.confirmEmail.trim().toLowerCase() !== profile.email.toLowerCase()) {
          throw badRequest("confirm_email_mismatch", "confirmEmail does not match the customer's email");
        }
        await store.deleteDevicesForUser(uid);
        await store.deleteUsageForUser(uid);
        await store.deleteNotesForUser(uid);
        if (profile.leadId) {
          await store.updateLead(profile.leadId, {
            email: `deleted-${profile.leadId}@deleted.invalid`,
            name: null,
            useCase: null,
            status: "unsubscribed",
          });
        }
        await store.updateProfile(uid, { status: "deleted", email: `deleted-${uid}@deleted.invalid`, compUntil: null });
        // Audit keeps no PII from the deleted account.
        await audit(adminId, body.action, uid, body.reason, { status: profile.status, plan: profile.plan }, { status: "deleted" });
        return c.json(await customerDetail(store, await loadCustomer(uid), now));
      }
    }
    await audit(adminId, body.action, uid, body.reason, before, after);
    return c.json(await customerDetail(store, await loadCustomer(uid), now));
  });

  r.post("/customers/:userId/notes", validate("json", AddNoteRequest), async (c) => {
    const profile = await loadCustomer(c.req.param("userId"));
    if (profile.status === "deleted") throw conflict("account_deleted", "This account was deleted");
    await store.insertNote({ userId: profile.userId, adminId: c.var.profile.userId, text: c.req.valid("json").text, createdAt: deps.now().toISOString() });
    return c.json(await customerDetail(store, profile, deps.now()));
  });

  r.get("/customers/:userId/export", async (c) => {
    const profile = await loadCustomer(c.req.param("userId"));
    const lead = profile.leadId ? await store.getLead(profile.leadId) : null;
    const detail = await customerDetail(store, profile, deps.now());
    await audit(c.var.profile.userId, "export", profile.userId, null, null, null);
    c.header("content-disposition", `attachment; filename="glint-export-${profile.userId}.json"`);
    return c.json({
      exportedAt: deps.now().toISOString(),
      profile: detail.customer,
      lead: lead ? { ...toLead(lead), consentAt: lead.consentAt, referrer: lead.referrer } : null,
      devices: detail.devices,
      subscriptions: detail.subscriptions,
      usage: (await store.listUsage(profile.userId, "1970-01-01")),
      notes: detail.notes,
      audit: detail.audit,
    });
  });

  /* ----------------------------- audit ----------------------------- */
  r.get("/audit", validate("query", PageQuery), async (c) => {
    const q = c.req.valid("query");
    const { items, total } = await store.listAudit({ offset: (q.page - 1) * q.pageSize, limit: q.pageSize });
    return c.json(AuditPage.parse({ items: items.map((a) => AdminAction.parse(a)), page: q.page, pageSize: q.pageSize, total }));
  });

  return r;
}
