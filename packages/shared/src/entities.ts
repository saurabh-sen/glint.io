import { z } from "zod";
import { AccountStatus, LicenceStatus, Plan } from "./plans";
import { LeadStatus, MacRam } from "./waitlist";

/** ISO-8601 timestamp string as sent over the wire. */
export const Timestamp = z.iso.datetime({ offset: true });

export const UserRole = z.enum(["user", "admin"]);
export type UserRole = z.infer<typeof UserRole>;

export const SubscriptionStatus = z.enum(["active", "past_due", "cancelled", "refunded"]);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatus>;

export const Lead = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  useCase: z.string().nullable(),
  macChip: z.string().nullable(),
  macRam: MacRam.nullable(),
  utmSource: z.string().nullable(),
  utmCampaign: z.string().nullable(),
  status: LeadStatus,
  inviteCode: z.string().nullable(),
  invitedAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type Lead = z.infer<typeof Lead>;

export const Device = z.object({
  id: z.string(),
  userId: z.string(),
  deviceHash: z.string(),
  macChip: z.string().nullable(),
  ramGb: z.number().int().nullable(),
  osVersion: z.string().nullable(),
  appVersion: z.string().nullable(),
  modelTier: z.string().nullable(),
  trialUsed: z.boolean(),
  revoked: z.boolean(),
  lastSeenAt: Timestamp,
  createdAt: Timestamp,
});
export type Device = z.infer<typeof Device>;

export const Subscription = z.object({
  id: z.string(),
  userId: z.string(),
  provider: z.string(),
  providerSubscriptionId: z.string().nullable(),
  status: SubscriptionStatus,
  plan: z.string(),
  price: z.number().int().nullable(), // minor units (paise / cents)
  currency: z.string().nullable(),
  currentPeriodEnd: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type Subscription = z.infer<typeof Subscription>;

/** A signed-up user (the `profiles` table). */
export const Profile = z.object({
  userId: z.string(), // Firebase UID (placeholder auth: any string)
  email: z.string(),
  leadId: z.string().nullable(),
  plan: Plan,
  role: UserRole,
  status: AccountStatus,
  trialStartedAt: Timestamp.nullable(),
  trialEndsAt: Timestamp.nullable(),
  trialExtendedDays: z.number().int(),
  compUntil: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type Profile = z.infer<typeof Profile>;

/** Row in the admin Customers table: profile plus derived fields. */
export const CustomerSummary = Profile.extend({
  licenceStatus: LicenceStatus,
  trialDaysLeft: z.number().int().nullable(),
  subscriptionStatus: SubscriptionStatus.nullable(),
  deviceCount: z.number().int(),
  lastSeenAt: Timestamp.nullable(),
  appVersion: z.string().nullable(),
  tasks7d: z.number().int(),
});
export type CustomerSummary = z.infer<typeof CustomerSummary>;

export const AdminAction = z.object({
  id: z.string(),
  adminId: z.string(),
  action: z.string(),
  targetUser: z.string().nullable(),
  reason: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()), // { before, after }
  createdAt: Timestamp,
});
export type AdminAction = z.infer<typeof AdminAction>;

export const AdminNote = z.object({
  id: z.string(),
  userId: z.string(),
  adminId: z.string(),
  text: z.string(),
  createdAt: Timestamp,
});
export type AdminNote = z.infer<typeof AdminNote>;

export const UsageDay = z.object({
  date: z.iso.date(),
  tasks: z.number().int(),
  failures: z.number().int(),
  localTasks: z.number().int(),
  byokTasks: z.number().int(),
});
export type UsageDay = z.infer<typeof UsageDay>;

export const CustomerDetail = z.object({
  customer: CustomerSummary,
  devices: z.array(Device),
  subscriptions: z.array(Subscription),
  notes: z.array(AdminNote),
  audit: z.array(AdminAction),
  usage: z.array(UsageDay), // last 30 days
});
export type CustomerDetail = z.infer<typeof CustomerDetail>;

/** One day in the dashboard's 30-day series (oldest first). */
export const DailyPoint = z.object({
  date: z.iso.date(),
  leads: z.number().int(),
  tasks: z.number().int(),
  localTasks: z.number().int(),
  byokTasks: z.number().int(),
});
export type DailyPoint = z.infer<typeof DailyPoint>;

export const DashboardStats = z.object({
  leadsToday: z.number().int(),
  leadsThisWeek: z.number().int(),
  leadsTotal: z.number().int(),
  confirmedRate: z.number(), // 0..1
  invited: z.number().int(),
  installed: z.number().int(), // profiles with at least one device
  activeTrials: z.number().int(),
  trialsEndingIn48h: z.number().int(),
  paidUsers: z.number().int(),
  mrrMinor: z.number().int(), // MRR in minor units of `currency`
  currency: z.string(),
  trialToPaidRate: z.number(), // 0..1
  tasksToday: z.number().int(),
  localTasksToday: z.number().int(),
  byokTasksToday: z.number().int(),
  failureRateToday: z.number(), // 0..1
  daily: z.array(DailyPoint), // last 30 days including today, oldest first
});
export type DashboardStats = z.infer<typeof DashboardStats>;
