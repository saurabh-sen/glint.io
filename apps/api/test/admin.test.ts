import {
  AuditPage,
  CustomerDetail,
  CustomerFilter,
  CustomerPage,
  DashboardStats,
  InviteResponse,
  LeadPage,
  Ok,
  devToken,
  type CustomerActionRequest,
} from "@glint/shared";
import { describe, expect, it } from "vitest";
import { DAY_MS } from "../src/lib/time";
import { ADMIN, ADMIN_UID, expectError, makeApp } from "./helpers";

describe("admin auth", () => {
  it("returns 401 without a token and 403 for non-admins", async () => {
    const t = await makeApp({ seed: true });
    expectError(await t.req("GET", "/api/admin/stats"), 401, "unauthorized");
    expectError(await t.req("GET", "/api/admin/stats", { token: devToken("u", "u@example.com") }), 403, "forbidden");
    // Admin flag on a token whose existing profile is a plain user: still forbidden.
    expectError(await t.req("GET", "/api/admin/stats", { token: devToken("user-01", "trialing-a@example.com", true) }), 403, "forbidden");
  });

  it("auto-creates an admin profile for admin dev tokens", async () => {
    const t = await makeApp();
    expect((await t.req("GET", "/api/admin/stats", { token: devToken("boss", "boss@glint.dev", true) })).status).toBe(200);
    const page = CustomerPage.parse((await t.req("GET", "/api/admin/customers?q=boss", { token: ADMIN })).json);
    expect(page.items[0]?.role).toBe("admin");
  });
});

describe("CORS preflight from the web origin", () => {
  it("allows Authorization and Content-Type for GET and POST on every /api route, including admin", async () => {
    const t = await makeApp();
    const routes: [string, string][] = [
      ["GET", "/api/admin/stats"],
      ["GET", "/api/admin/leads"],
      ["POST", "/api/admin/leads/invite"],
      ["GET", "/api/admin/customers/user-01"],
      ["POST", "/api/admin/customers/user-01/actions"],
      ["POST", "/api/admin/customers/user-01/notes"],
      ["GET", "/api/admin/audit"],
      ["POST", "/api/waitlist"],
      ["GET", "/api/me"],
      ["POST", "/api/session"],
      ["GET", "/api/dev/outbox"],
    ];
    for (const [method, path] of routes) {
      const r = await t.req("OPTIONS", path, {
        headers: { origin: "http://web.test", "access-control-request-method": method, "access-control-request-headers": "authorization,content-type" },
      });
      expect(r.status, path).toBeLessThan(300);
      expect(r.headers.get("access-control-allow-origin"), path).toBe("http://web.test");
      const headers = r.headers.get("access-control-allow-headers")?.toLowerCase() ?? "";
      expect(headers, path).toContain("authorization");
      expect(headers, path).toContain("content-type");
      expect(r.headers.get("access-control-allow-methods"), path).toContain(method);
    }
    // The actual request also carries the CORS header (including on errors).
    const res = await t.req("GET", "/api/admin/stats", { headers: { origin: "http://web.test" } });
    expect(res.status).toBe(401);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://web.test");
  });
});

describe("seeded dashboard", () => {
  it("stats parse and reflect the seed", async () => {
    const t = await makeApp({ seed: true });
    const s = DashboardStats.parse((await t.req("GET", "/api/admin/stats", { token: ADMIN })).json);
    expect(s.leadsTotal).toBe(40);
    expect(s.leadsToday).toBeGreaterThan(0);
    expect(s.activeTrials).toBeGreaterThanOrEqual(4);
    expect(s.trialsEndingIn48h).toBe(2);
    expect(s.paidUsers).toBe(2);
    expect(s.mrrMinor).toBe(1800);
    expect(s.confirmedRate).toBeGreaterThan(0);
    expect(s.confirmedRate).toBeLessThanOrEqual(1);
    expect(s.tasksToday).toBeGreaterThanOrEqual(0);

    // daily: 30 UTC days ending today, oldest first, consistent with the headline numbers.
    expect(s.daily).toHaveLength(30);
    const today = new Date().toISOString().slice(0, 10);
    expect(s.daily.at(-1)?.date).toBe(today);
    expect(s.daily.map((d) => d.date)).toEqual([...s.daily.map((d) => d.date)].sort());
    expect(new Set(s.daily.map((d) => d.date)).size).toBe(30);
    expect(s.daily.at(-1)).toMatchObject({ leads: s.leadsToday, tasks: s.tasksToday, localTasks: s.localTasksToday, byokTasks: s.byokTasksToday });
    expect(s.daily.reduce((n, d) => n + d.leads, 0)).toBeLessThanOrEqual(s.leadsTotal);
    expect(s.daily.reduce((n, d) => n + d.tasks, 0)).toBeGreaterThan(s.tasksToday);
  });

  it("daily reflects new leads and heartbeats today", async () => {
    const t = await makeApp();
    const { token, deviceHash } = await t.onboardedUser("dy", "dy@example.com");
    await t.req("POST", "/api/devices/heartbeat", {
      token,
      body: { deviceHash, appVersion: "0.1.0", tasks: 4, failures: 0, localTasks: 3, byokTasks: 1 },
    });
    const s = DashboardStats.parse((await t.req("GET", "/api/admin/stats", { token: ADMIN })).json);
    expect(s.daily.at(-1)).toMatchObject({ leads: 1, tasks: 4, localTasks: 3, byokTasks: 1 });
    expect(s.daily.slice(0, -1).every((d) => d.leads === 0 && d.tasks === 0)).toBe(true);
  });

  it("leads list filters and paginates", async () => {
    const t = await makeApp({ seed: true });
    const all = LeadPage.parse((await t.req("GET", "/api/admin/leads?pageSize=10&page=2", { token: ADMIN })).json);
    expect(all).toMatchObject({ page: 2, pageSize: 10, total: 40 });
    expect(all.items).toHaveLength(10);
    for (const status of ["pending", "confirmed", "invited", "joined", "unsubscribed"] as const) {
      const p = LeadPage.parse((await t.req("GET", `/api/admin/leads?status=${status}&pageSize=100`, { token: ADMIN })).json);
      expect(p.total).toBeGreaterThan(0);
      expect(p.items.every((l) => l.status === status)).toBe(true);
    }
    const q = LeadPage.parse((await t.req("GET", "/api/admin/leads?q=paid-a@", { token: ADMIN })).json);
    expect(q.total).toBe(1);
    const ram = LeadPage.parse((await t.req("GET", "/api/admin/leads?macRam=16&pageSize=100", { token: ADMIN })).json);
    expect(ram.items.every((l) => l.macRam === "16")).toBe(true);
    expectError(await t.req("GET", "/api/admin/leads?status=bogus", { token: ADMIN }), 400, "validation_failed");
    expectError(await t.req("GET", "/api/admin/leads?since=month", { token: ADMIN }), 400, "validation_failed");
    expectError(await t.req("GET", "/api/admin/leads?pageSize=500", { token: ADMIN }), 400, "validation_failed");
  });

  it("leads list supports since=today|week with other filters and pagination", async () => {
    const t = await makeApp({ seed: true });
    const stats = DashboardStats.parse((await t.req("GET", "/api/admin/stats", { token: ADMIN })).json);
    const startToday = new Date(new Date().toISOString().slice(0, 10)).getTime();
    const weekAgo = Date.now() - 7 * DAY_MS;

    const today = LeadPage.parse((await t.req("GET", "/api/admin/leads?since=today&pageSize=100", { token: ADMIN })).json);
    expect(today.total).toBe(stats.leadsToday);
    expect(today.total).toBeGreaterThan(0);
    expect(today.items.every((l) => Date.parse(l.createdAt) >= startToday)).toBe(true);

    const week = LeadPage.parse((await t.req("GET", "/api/admin/leads?since=week&pageSize=100", { token: ADMIN })).json);
    expect(week.total).toBe(stats.leadsThisWeek);
    expect(week.total).toBeGreaterThan(today.total);
    expect(week.items.every((l) => Date.parse(l.createdAt) >= weekAgo)).toBe(true);

    const paged = LeadPage.parse((await t.req("GET", "/api/admin/leads?since=week&pageSize=2&page=2", { token: ADMIN })).json);
    expect(paged).toMatchObject({ page: 2, pageSize: 2, total: week.total });
    expect(paged.items.map((l) => l.id)).toEqual(week.items.slice(2, 4).map((l) => l.id));

    const pendingWeek = LeadPage.parse((await t.req("GET", "/api/admin/leads?since=week&status=pending&pageSize=100", { token: ADMIN })).json);
    expect(pendingWeek.total).toBeGreaterThan(0);
    expect(pendingWeek.total).toBeLessThanOrEqual(week.total);
    expect(pendingWeek.items.every((l) => l.status === "pending" && Date.parse(l.createdAt) >= weekAgo)).toBe(true);
  });

  it("every customer filter returns matching, non-empty results", async () => {
    const t = await makeApp({ seed: true });
    const expected: Record<string, (c: CustomerPage["items"][number]) => boolean> = {
      all: () => true,
      trialing: (c) => c.licenceStatus === "trialing",
      ending_soon: (c) => c.licenceStatus === "trialing" && (c.trialDaysLeft ?? 99) <= 2,
      expired: (c) => c.licenceStatus === "expired",
      paid: (c) => c.subscriptionStatus === "active",
      cancelled: (c) => c.subscriptionStatus === "cancelled",
      byok: (c) => c.plan === "byok",
      inactive_7d: (c) => c.lastSeenAt === null || Date.now() - Date.parse(c.lastSeenAt) > 7 * DAY_MS,
      suspended: (c) => c.status === "suspended",
    };
    for (const filter of CustomerFilter.options) {
      const page = CustomerPage.parse((await t.req("GET", `/api/admin/customers?filter=${filter}&pageSize=100`, { token: ADMIN })).json);
      expect(page.total, filter).toBeGreaterThan(0);
      expect(page.items.every(expected[filter]!), filter).toBe(true);
    }
    const all = CustomerPage.parse((await t.req("GET", "/api/admin/customers?pageSize=100", { token: ADMIN })).json);
    expect(all.total).toBeGreaterThanOrEqual(12);
    const comp = all.items.find((c) => c.email === "comp@example.com");
    expect(comp?.licenceStatus).toBe("active");
    const q = CustomerPage.parse((await t.req("GET", "/api/admin/customers?q=byok", { token: ADMIN })).json);
    expect(q.total).toBe(2);
  });

  it("customer detail has devices, subscriptions, notes, audit and 30 days of usage", async () => {
    const t = await makeApp({ seed: true });
    const d = CustomerDetail.parse((await t.req("GET", "/api/admin/customers/user-07", { token: ADMIN })).json);
    expect(d.customer.email).toBe("paid-a@example.com");
    expect(d.devices).toHaveLength(2);
    expect(d.subscriptions).toHaveLength(1);
    expect(d.notes.length).toBeGreaterThan(0);
    expect(d.usage.length).toBeGreaterThan(5);
    expect(d.usage.length).toBeLessThanOrEqual(30);
    expectError(await t.req("GET", "/api/admin/customers/nobody", { token: ADMIN }), 404, "customer_not_found");
  });

  it("audit list parses and paginates", async () => {
    const t = await makeApp({ seed: true });
    const a = AuditPage.parse((await t.req("GET", "/api/admin/audit?pageSize=2", { token: ADMIN })).json);
    expect(a.items).toHaveLength(2);
    expect(a.total).toBeGreaterThanOrEqual(4);
  });
});

describe("lead actions", () => {
  it("invites the next N confirmed leads oldest first and resends confirmations", async () => {
    const t = await makeApp({ seed: true });
    const confirmed = LeadPage.parse((await t.req("GET", "/api/admin/leads?status=confirmed&pageSize=100", { token: ADMIN })).json).items;
    const oldest = [...confirmed].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, 3).map((l) => l.id);
    const r = InviteResponse.parse((await t.req("POST", "/api/admin/leads/invite", { token: ADMIN, body: { count: 3 } })).json);
    expect(r.invited.map((l) => l.id)).toEqual(oldest);
    expect(r.invited.every((l) => l.status === "invited" && l.inviteCode && l.invitedAt)).toBe(true);
    for (const l of r.invited) expect((await t.outbox(l.email)).some((e) => e.template === "invite")).toBe(true);

    expectError(await t.req("POST", "/api/admin/leads/invite", { token: ADMIN, body: { leadIds: ["missing"] } }), 404, "lead_not_found");
    expectError(await t.req("POST", "/api/admin/leads/invite", { token: ADMIN, body: {} }), 400, "validation_failed");

    const pending = LeadPage.parse((await t.req("GET", "/api/admin/leads?status=pending", { token: ADMIN })).json).items[0]!;
    expect(Ok.parse((await t.req("POST", `/api/admin/leads/${pending.id}/resend-confirmation`, { token: ADMIN })).json).ok).toBe(true);
    expect((await t.outbox(pending.email)).some((e) => e.template === "confirm")).toBe(true);
    expectError(await t.req("POST", `/api/admin/leads/${r.invited[0]!.id}/resend-confirmation`, { token: ADMIN }), 409, "not_pending");
  });
});

describe("customer actions", () => {
  it("each action updates the customer and writes an audit row with before/after", async () => {
    const t = await makeApp();
    const { token, deviceHash } = await t.onboardedUser("cx", "cx@example.com");
    await t.req("POST", "/api/plan", { token, body: { plan: "on_device" } });
    await t.req("POST", "/api/trial/start", { token, body: { deviceHash } });
    const deviceId = CustomerDetail.parse((await t.req("GET", "/api/admin/customers/cx", { token: ADMIN })).json).devices[0]!.id;
    const until = new Date(Date.now() + 90 * DAY_MS).toISOString();

    const cases: [CustomerActionRequest, (d: CustomerDetail) => void][] = [
      [{ action: "extend_trial", days: 3, reason: "bug" }, (d) => expect(d.customer.trialExtendedDays).toBe(3)],
      [{ action: "reset_trial", reason: "retry" }, (d) => {
        expect(d.customer.trialEndsAt).toBeNull();
        expect(d.devices[0]?.trialUsed).toBe(false);
      }],
      [{ action: "grant_comp", until, reason: "partner" }, (d) => expect(d.customer.licenceStatus).toBe("active")],
      [{ action: "change_plan", plan: "byok", reason: "asked" }, (d) => expect(d.customer.plan).toBe("byok")],
      [{ action: "revoke_device", deviceId, reason: "lost" }, (d) => expect(d.devices[0]?.revoked).toBe(true)],
      [{ action: "suspend", reason: "abuse" }, (d) => expect(d.customer.status).toBe("suspended")],
      [{ action: "unsuspend", reason: "ok now" }, (d) => expect(d.customer.status).toBe("active")],
      [{ action: "resend_email", template: "invite" }, () => {}],
      [{ action: "resend_email", template: "welcome", reason: "user lost the email" }, () => {}],
      [{ action: "resend_email", template: "magic_link" }, () => {}],
    ];
    for (const [body, check] of cases) {
      const r = await t.req("POST", "/api/admin/customers/cx/actions", { token: ADMIN, body });
      expect(r.status, `${body.action}: ${JSON.stringify(r.json)}`).toBe(200);
      const d = CustomerDetail.parse(r.json);
      check(d);
      const row = d.audit[0]!;
      expect(row).toMatchObject({ action: body.action, adminId: ADMIN_UID, targetUser: "cx" });
      expect(row.payload).toHaveProperty("before");
      expect(row.payload).toHaveProperty("after");
      expect(row.reason).toBe("reason" in body ? body.reason : null);
    }
    const mails = await t.outbox("cx@example.com");
    for (const tpl of ["invite", "welcome", "magic_link"]) expect(mails.some((m) => m.template === tpl)).toBe(true);

    expectError(await t.req("POST", "/api/admin/customers/cx/actions", { token: ADMIN, body: { action: "suspend" } }), 400, "validation_failed");
    expectError(await t.req("POST", "/api/admin/customers/cx/actions", { token: ADMIN, body: { action: "suspend", reason: "x" } }), 400, "validation_failed");
    expectError(
      await t.req("POST", "/api/admin/customers/cx/actions", { token: ADMIN, body: { action: "revoke_device", deviceId: "nope", reason: "lost" } }),
      404,
      "device_not_found",
    );
  });

  it("delete requires a matching confirmEmail and scrubs personal data", async () => {
    const t = await makeApp();
    const { token } = await t.onboardedUser("del", "del@example.com");
    expectError(
      await t.req("POST", "/api/admin/customers/del/actions", { token: ADMIN, body: { action: "delete", confirmEmail: "other@example.com", reason: "user asked" } }),
      400,
      "confirm_email_mismatch",
    );
    const r = await t.req("POST", "/api/admin/customers/del/actions", { token: ADMIN, body: { action: "delete", confirmEmail: "DEL@example.com", reason: "user asked" } });
    const d = CustomerDetail.parse(r.json);
    expect(d.customer.status).toBe("deleted");
    expect(d.customer.email).not.toContain("del@example.com");
    expect(d.devices).toHaveLength(0);
    expect(d.audit[0]).toMatchObject({ action: "delete", reason: "user asked" });
    expectError(await t.req("GET", "/api/me", { token }), 403, "account_deleted");
    const list = CustomerPage.parse((await t.req("GET", "/api/admin/customers?q=del", { token: ADMIN })).json);
    expect(list.total).toBe(0);
    expect(LeadPage.parse((await t.req("GET", "/api/admin/leads?q=del@example.com", { token: ADMIN })).json).total).toBe(0);
  });

  it("adds notes and exports everything stored for a user (audited)", async () => {
    const t = await makeApp();
    await t.onboardedUser("nx", "nx@example.com");
    const d = CustomerDetail.parse((await t.req("POST", "/api/admin/customers/nx/notes", { token: ADMIN, body: { text: "Called, happy." } })).json);
    expect(d.notes[0]).toMatchObject({ text: "Called, happy.", adminId: ADMIN_UID });
    expectError(await t.req("POST", "/api/admin/customers/nx/notes", { token: ADMIN, body: { text: "  " } }), 400, "validation_failed");

    const ex = await t.req("GET", "/api/admin/customers/nx/export", { token: ADMIN });
    expect(ex.status).toBe(200);
    expect(ex.json).toMatchObject({ profile: { userId: "nx" }, lead: { email: "nx@example.com" } });
    expect((ex.json as { devices: unknown[] }).devices).toHaveLength(1);
    const audit = AuditPage.parse((await t.req("GET", "/api/admin/audit", { token: ADMIN })).json);
    expect(audit.items[0]).toMatchObject({ action: "export", targetUser: "nx" });
  });
});
