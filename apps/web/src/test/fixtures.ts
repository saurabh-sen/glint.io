import { AuditPage, CustomerDetail, CustomerPage, DashboardStats, DevEmail, LeadPage } from "@glint/shared";

/**
 * Typed fixtures parsed with the shared zod schemas at import time,
 * so they fail loudly if the contract changes.
 */

const t = (iso: string) => iso;

export const statsFixture = DashboardStats.parse({
  leadsToday: 12,
  leadsThisWeek: 87,
  leadsTotal: 1430,
  confirmedRate: 0.62,
  invited: 240,
  installed: 180,
  activeTrials: 44,
  trialsEndingIn48h: 6,
  paidUsers: 31,
  mrrMinor: 2_480_00,
  currency: "USD",
  trialToPaidRate: 0.27,
  tasksToday: 960,
  localTasksToday: 700,
  byokTasksToday: 260,
  failureRateToday: 0.034,
  daily: Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 9, 9 + i)).toISOString().slice(0, 10), // 2026-10-09 .. 2026-11-07
    leads: 5 + (i % 9),
    tasks: 600 + i * 12,
    localTasks: 450 + i * 8,
    byokTasks: 150 + i * 4,
  })),
});

export const leadPageFixture = LeadPage.parse({
  page: 1,
  pageSize: 25,
  total: 2,
  items: [
    {
      id: "lead_1",
      email: "ada@example.com",
      name: "Ada",
      useCase: "Summarising PDFs",
      macChip: "M3",
      macRam: "16",
      utmSource: "hn",
      utmCampaign: "launch",
      status: "confirmed",
      inviteCode: null,
      invitedAt: null,
      createdAt: t("2026-11-01T10:00:00.000Z"),
    },
    {
      id: "lead_2",
      email: "grace@example.com",
      name: null,
      useCase: null,
      macChip: null,
      macRam: null,
      utmSource: null,
      utmCampaign: null,
      status: "pending",
      inviteCode: null,
      invitedAt: null,
      createdAt: t("2026-11-02T10:00:00.000Z"),
    },
  ],
});

const customer = {
  userId: "user_1",
  email: "linus@example.com",
  leadId: "lead_9",
  plan: "on_device",
  role: "user",
  status: "active",
  trialStartedAt: t("2026-11-01T00:00:00.000Z"),
  trialEndsAt: t("2026-11-08T00:00:00.000Z"),
  trialExtendedDays: 0,
  compUntil: null,
  createdAt: t("2026-10-30T00:00:00.000Z"),
  licenceStatus: "trialing",
  trialDaysLeft: 1,
  subscriptionStatus: null,
  deviceCount: 1,
  lastSeenAt: t("2026-11-06T09:00:00.000Z"),
  appVersion: "0.1.0",
  tasks7d: 42,
} as const;

export const customerPageFixture = CustomerPage.parse({
  page: 1,
  pageSize: 25,
  total: 1,
  items: [customer],
});

export const customerDetailFixture = CustomerDetail.parse({
  customer,
  devices: [
    {
      id: "dev_1",
      userId: "user_1",
      deviceHash: "a1b2c3d4e5f6a7b8c9d0",
      macChip: "M2",
      ramGb: 16,
      osVersion: "15.1",
      appVersion: "0.1.0",
      modelTier: "qwen-4b",
      trialUsed: true,
      revoked: false,
      lastSeenAt: t("2026-11-06T09:00:00.000Z"),
      createdAt: t("2026-11-01T00:00:00.000Z"),
    },
  ],
  subscriptions: [],
  notes: [{ id: "note_1", userId: "user_1", adminId: "dev-admin", text: "Asked about Intel support", createdAt: t("2026-11-03T00:00:00.000Z") }],
  audit: [
    {
      id: "audit_1",
      adminId: "dev-admin",
      action: "extend_trial",
      targetUser: "user_1",
      reason: "Support request",
      payload: { before: { trialExtendedDays: 0 }, after: { trialExtendedDays: 3 } },
      createdAt: t("2026-11-04T00:00:00.000Z"),
    },
  ],
  usage: Array.from({ length: 30 }, (_, i) => ({
    date: `2026-10-${String(i + 1).padStart(2, "0")}`,
    tasks: i % 5,
    failures: i % 7 === 0 ? 1 : 0,
    localTasks: i % 5 > 1 ? i % 5 - 1 : i % 5,
    byokTasks: i % 5 > 1 ? 1 : 0,
  })),
});

export const auditPageFixture = AuditPage.parse({ page: 1, pageSize: 25, total: 1, items: customerDetailFixture.audit });

export const outboxFixture = {
  emails: [
    DevEmail.parse({
      id: "mail_1",
      to: "ada@example.com",
      template: "confirm",
      subject: "Confirm your spot on the Glint waitlist",
      links: ["http://localhost:3000/confirm?token=abc"],
      createdAt: t("2026-11-06T09:00:00.000Z"),
    }),
  ],
};

/** A fetch Response with a JSON body. */
export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
