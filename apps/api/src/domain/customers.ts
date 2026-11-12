import {
  AdminAction,
  AdminNote,
  CustomerDetail,
  CustomerSummary,
  Device,
  Profile,
  Subscription,
  UsageDay,
  type CustomerFilter,
  type LicenceStatus,
} from "@glint/shared";
import type { Store } from "../adapters/store";
import { DAY_MS, HOUR_MS, addDays, dateKey } from "../lib/time";

export type LicenceState = { status: LicenceStatus; features: string[] };

export const hasActiveSubscription = (subs: Subscription[]) => subs.some((s) => s.status === "active");

/**
 * Licence status precedence (suspension is handled by the caller, which refuses to issue a token):
 * comp/active subscription → active; plan byok → none; latest subscription cancelled/refunded (no running trial) → cancelled;
 * trial in future → trialing; trial in past → expired; otherwise none.
 */
export function licenceState(profile: Profile, subs: Subscription[], now: Date): LicenceState {
  const t = now.getTime();
  const trialRunning = profile.trialEndsAt !== null && Date.parse(profile.trialEndsAt) > t;
  let status: LicenceStatus;
  if ((profile.compUntil && Date.parse(profile.compUntil) > t) || hasActiveSubscription(subs)) status = "active";
  else if (profile.plan === "byok") status = "none";
  else if (subs[0] && (subs[0].status === "cancelled" || subs[0].status === "refunded") && !trialRunning) status = "cancelled";
  else if (trialRunning) status = "trialing";
  else if (profile.trialEndsAt !== null) status = "expired";
  else status = "none";
  const full = status === "active" || status === "trialing";
  const features: string[] = [];
  if (full) features.push("local");
  if (full || profile.plan === "byok") features.push("byok");
  return { status, features };
}

export function trialDaysLeft(profile: Profile, now: Date): number | null {
  if (!profile.trialEndsAt) return null;
  return Math.max(0, Math.ceil((Date.parse(profile.trialEndsAt) - now.getTime()) / DAY_MS));
}

export async function customerSummary(store: Store, profile: Profile, now: Date): Promise<CustomerSummary> {
  const [devices, subs, usage] = await Promise.all([
    store.listDevices(profile.userId),
    store.listSubscriptions(profile.userId),
    store.listUsage(profile.userId, dateKey(addDays(now, -6))),
  ]);
  const active = devices.filter((d) => !d.revoked);
  const latest = [...devices].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))[0];
  return CustomerSummary.parse({
    ...Profile.parse(profile),
    licenceStatus: licenceState(profile, subs, now).status,
    trialDaysLeft: trialDaysLeft(profile, now),
    subscriptionStatus: subs[0]?.status ?? null,
    deviceCount: active.length,
    lastSeenAt: latest?.lastSeenAt ?? null,
    appVersion: latest?.appVersion ?? null,
    tasks7d: usage.reduce((n, u) => n + u.tasks, 0),
  });
}

export async function customerDetail(store: Store, profile: Profile, now: Date): Promise<CustomerDetail> {
  const [customer, devices, subscriptions, notes, audit, usage] = await Promise.all([
    customerSummary(store, profile, now),
    store.listDevices(profile.userId),
    store.listSubscriptions(profile.userId),
    store.listNotes(profile.userId),
    store.listAudit({ targetUser: profile.userId, offset: 0, limit: 100 }),
    store.listUsage(profile.userId, dateKey(addDays(now, -29))),
  ]);
  return CustomerDetail.parse({
    customer,
    devices: devices.map((d) => Device.parse(d)),
    subscriptions: subscriptions.map((s) => Subscription.parse(s)),
    notes: notes.map((n) => AdminNote.parse(n)),
    audit: audit.items.map((a) => AdminAction.parse(a)),
    usage: usage.map((u) => UsageDay.parse(u)),
  });
}

export function matchesFilter(c: CustomerSummary, filter: CustomerFilter, now: Date): boolean {
  const t = now.getTime();
  switch (filter) {
    case "all":
      return true;
    case "trialing":
      return c.licenceStatus === "trialing";
    case "ending_soon":
      return c.licenceStatus === "trialing" && c.trialEndsAt !== null && Date.parse(c.trialEndsAt) - t <= 48 * HOUR_MS;
    case "expired":
      return c.licenceStatus === "expired";
    case "paid":
      return c.subscriptionStatus === "active";
    case "cancelled":
      return c.subscriptionStatus === "cancelled" || c.subscriptionStatus === "refunded";
    case "byok":
      return c.plan === "byok";
    case "inactive_7d":
      return c.lastSeenAt === null || t - Date.parse(c.lastSeenAt) > 7 * DAY_MS;
    case "suspended":
      return c.status === "suspended";
  }
}
