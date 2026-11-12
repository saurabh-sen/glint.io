import { createHash } from "node:crypto";
import { devUidFromEmail, type LeadStatus, type Plan, type Profile, type SubscriptionStatus } from "@glint/shared";
import type { LeadRow, Store } from "./adapters/store";
import { DAY_MS, HOUR_MS, dateKey } from "./lib/time";

export const SEED_ADMIN = { uid: devUidFromEmail("admin@glint.dev"), email: "admin@glint.dev" } as const;

/** Small deterministic PRNG so seed data is stable across restarts (dates are relative to `now`). */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ["Aarav", "Diya", "Kabir", "Meera", "Rohan", "Ananya", "Vikram", "Isha", "Arjun", "Sara", "Liam", "Emma", "Noah", "Olivia", "Mateo", "Yuki", "Chen", "Fatima", "Lucas", "Priya"];
const LAST = ["Sharma", "Iyer", "Khan", "Patel", "Singh", "Nair", "Smith", "Garcia", "Tanaka", "Wang", "Rossi", "Müller", "Okafor", "Silva"];
const USE_CASES = ["Summarise long PDFs", "Rename and tidy downloads", "Draft quick email replies", "Find files fast", "Explain code snippets", null];
const CHIPS = ["M1", "M1 Pro", "M2", "M2 Max", "M3", "M3 Pro", "M4", "M4 Pro"];
const RAMS = ["8", "16", "24", "32+", "unknown"] as const;
const UTM = [["twitter", "launch"], ["producthunt", "beta"], ["newsletter", "nov"], [null, null], ["reddit", "macapps"]] as const;

type CustomerSpec = {
  key: string;
  plan: Plan;
  trialEndsInH?: number; // relative to now; negative = past
  sub?: SubscriptionStatus;
  compDays?: number;
  status?: Profile["status"];
  lastSeenDaysAgo?: number | null; // null = no device
  devices?: number;
};

const CUSTOMERS: CustomerSpec[] = [
  { key: "trialing-a", plan: "on_device", trialEndsInH: 5 * 24 },
  { key: "trialing-b", plan: "on_device", trialEndsInH: 3 * 24 + 6 },
  { key: "ending-soon-a", plan: "on_device", trialEndsInH: 20 },
  { key: "ending-soon-b", plan: "on_device", trialEndsInH: 40 },
  { key: "expired-a", plan: "on_device", trialEndsInH: -3 * 24, lastSeenDaysAgo: 2 },
  { key: "expired-b", plan: "on_device", trialEndsInH: -10 * 24, lastSeenDaysAgo: 9 },
  { key: "paid-a", plan: "on_device", trialEndsInH: -20 * 24, sub: "active", devices: 2 },
  { key: "paid-b", plan: "on_device", trialEndsInH: -12 * 24, sub: "active" },
  { key: "comp", plan: "on_device", trialEndsInH: -15 * 24, compDays: 60 },
  { key: "byok-a", plan: "byok" },
  { key: "byok-b", plan: "byok", lastSeenDaysAgo: null },
  { key: "suspended", plan: "on_device", trialEndsInH: 4 * 24, status: "suspended", lastSeenDaysAgo: 4 },
  { key: "cancelled", plan: "on_device", trialEndsInH: -25 * 24, sub: "cancelled", lastSeenDaysAgo: 3 },
];

const LEAD_STATUSES: LeadStatus[] = [
  ...Array<LeadStatus>(10).fill("pending"),
  ...Array<LeadStatus>(10).fill("confirmed"),
  ...Array<LeadStatus>(5).fill("invited"),
  ...Array<LeadStatus>(2).fill("unsubscribed"),
];

const hash = (s: string) => createHash("sha256").update(`seed-device:${s}`).digest("hex");

/** Fills an empty store with realistic demo data. Idempotent: does nothing if the admin profile exists. */
export async function seed(store: Store, now: Date) {
  if (await store.getProfile(SEED_ADMIN.uid)) return;
  const rand = rng(42);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const T = now.getTime();

  await store.insertProfile({
    userId: SEED_ADMIN.uid,
    email: SEED_ADMIN.email,
    leadId: null,
    plan: "byok",
    role: "admin",
    status: "active",
    trialStartedAt: null,
    trialEndsAt: null,
    trialExtendedDays: 0,
    compUntil: null,
    createdAt: ago(40 * DAY_MS),
  });

  // 27 plain leads + 13 joined leads (one per customer) = 40 leads.
  const makeLead = async (i: number, status: LeadStatus, createdMsAgo: number, emailOverride?: string): Promise<LeadRow> => {
    const first = pick(FIRST);
    const last = pick(LAST);
    const [utmSource, utmCampaign] = pick(UTM);
    const invited = status === "invited" || status === "joined";
    return store.insertLead({
      email: emailOverride ?? `${first}.${last}.${i}@example.com`.toLowerCase(),
      name: `${first} ${last}`,
      useCase: pick(USE_CASES),
      macChip: pick(CHIPS),
      macRam: pick(RAMS),
      utmSource,
      utmCampaign,
      referrer: null,
      status,
      inviteCode: invited ? `GLINT-SEED-${String(i).padStart(4, "0")}` : null,
      invitedAt: invited ? ago(createdMsAgo - 2 * DAY_MS) : null,
      confirmToken: `seed-confirm-${i}`,
      consentAt: ago(createdMsAgo),
      createdAt: ago(createdMsAgo),
    });
  };

  for (let i = 0; i < LEAD_STATUSES.length; i++) {
    const status = LEAD_STATUSES[i] as LeadStatus;
    // Spread over 30 days; a few today, pending ones skew recent.
    const maxDays = status === "pending" ? 6 : status === "invited" ? 25 : 30;
    const createdMsAgo = i < 3 ? (i + 1) * HOUR_MS : (1 + rand() * (maxDays - 1)) * DAY_MS;
    await makeLead(i + 1, status, status === "invited" ? Math.max(createdMsAgo, 3 * DAY_MS) : createdMsAgo);
  }

  const customerIds: string[] = [];
  for (let n = 0; n < CUSTOMERS.length; n++) {
    const spec = CUSTOMERS[n] as CustomerSpec;
    const userId = `user-${String(n + 1).padStart(2, "0")}`;
    customerIds.push(userId);
    const email = `${spec.key}@example.com`;
    const lead = await makeLead(100 + n, "joined", (28 + n) * DAY_MS, email);
    const trialEndsAt = spec.trialEndsInH !== undefined ? new Date(T + spec.trialEndsInH * HOUR_MS) : null;
    const trialStartedAt = trialEndsAt ? new Date(trialEndsAt.getTime() - 7 * DAY_MS) : null;
    const createdAt = ago((26 - n) * DAY_MS);
    await store.insertProfile({
      userId,
      email,
      leadId: lead.id,
      plan: spec.plan,
      role: "user",
      status: spec.status ?? "active",
      trialStartedAt: trialStartedAt?.toISOString() ?? null,
      trialEndsAt: trialEndsAt?.toISOString() ?? null,
      trialExtendedDays: spec.key === "ending-soon-b" ? 3 : 0,
      compUntil: spec.compDays ? new Date(T + spec.compDays * DAY_MS).toISOString() : null,
      createdAt,
    });

    const lastSeenDaysAgo = spec.lastSeenDaysAgo === undefined ? rand() * 0.5 : spec.lastSeenDaysAgo;
    if (lastSeenDaysAgo === null) continue; // never installed
    const ramGb = pick([8, 16, 16, 24, 32]);
    const deviceCount = spec.devices ?? 1;
    for (let d = 0; d < deviceCount; d++) {
      await store.insertDevice({
        userId,
        deviceHash: hash(`${userId}-${d}`),
        macChip: pick(CHIPS),
        ramGb,
        osVersion: pick(["14.6", "15.1", "15.3"]),
        appVersion: pick(["0.1.0", "0.1.0", "0.0.9"]),
        modelTier: spec.plan === "byok" ? null : ramGb >= 16 ? "qwen-4b" : "qwen-1.7b",
        trialUsed: d === 0 && trialStartedAt !== null,
        revoked: false,
        lastSeenAt: ago((lastSeenDaysAgo + d) * DAY_MS),
        createdAt,
      });
    }

    if (spec.sub) {
      await store.insertSubscription({
        userId,
        provider: "dev",
        providerSubscriptionId: `sub_seed_${userId}`,
        status: spec.sub,
        plan: "on_device_monthly",
        price: 900,
        currency: "USD",
        currentPeriodEnd: new Date(T + (spec.sub === "active" ? 18 : -5) * DAY_MS).toISOString(),
        createdAt: ago(12 * DAY_MS),
      });
    }

    // 30 days of usage, stopping at last seen.
    for (let day = 0; day < 30; day++) {
      if (day < Math.floor(lastSeenDaysAgo)) continue;
      if (T - day * DAY_MS < Date.parse(createdAt)) break;
      const tasks = Math.floor(rand() * 18);
      if (!tasks) continue;
      const failures = Math.floor(rand() * Math.min(3, tasks));
      const byok = spec.plan === "byok" ? tasks : Math.floor(rand() * tasks * 0.2);
      await store.addUsage(userId, dateKey(T - day * DAY_MS), { tasks, failures, localTasks: tasks - byok, byokTasks: byok });
    }
  }

  const uid = (key: string) => customerIds[CUSTOMERS.findIndex((c) => c.key === key)] as string;
  const notes: [string, string, number][] = [
    [uid("paid-a"), "Power user, asked about a team plan.", 5],
    [uid("suspended"), "Chargeback opened, suspended pending review.", 2],
    [uid("ending-soon-b"), "Lost 3 days to a model download bug; extended trial.", 6],
    [uid("comp"), "Design partner, comp for 60 days.", 15],
  ];
  for (const [userId, text, days] of notes) {
    await store.insertNote({ userId, adminId: SEED_ADMIN.uid, text, createdAt: ago(days * DAY_MS) });
  }
  const actions: [string, string, string | null, Record<string, unknown>, number][] = [
    ["extend_trial", uid("ending-soon-b"), "Model download bug", { before: { trialExtendedDays: 0 }, after: { trialExtendedDays: 3 } }, 6],
    ["grant_comp", uid("comp"), "Design partner", { before: { compUntil: null }, after: { compUntil: new Date(T + 60 * DAY_MS).toISOString() } }, 15],
    ["suspend", uid("suspended"), "Chargeback", { before: { status: "active" }, after: { status: "suspended" } }, 2],
    ["invite", "", null, { before: null, after: { count: 5 } }, 3],
  ];
  for (const [action, target, reason, payload, days] of actions) {
    await store.insertAudit({ adminId: SEED_ADMIN.uid, action, targetUser: target || null, reason, payload, createdAt: ago(days * DAY_MS) });
  }
}
