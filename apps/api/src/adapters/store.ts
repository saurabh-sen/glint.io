import type { AdminAction, AdminNote, Device, Lead, LeadStatus, Profile, Subscription, UsageDay } from "@glint/shared";

/** Lead as stored: the contract `Lead` plus private columns that never go over the wire. */
export type LeadRow = Lead & { confirmToken: string | null; consentAt: string; referrer: string | null };

export type NewLead = Omit<LeadRow, "id" | "createdAt"> & { createdAt?: string };
export type LeadListFilter = { status?: LeadStatus; macRam?: string; q?: string; createdSince?: string; offset: number; limit: number };
export type UsageRow = UsageDay & { userId: string };
export type UsageDelta = { tasks: number; failures: number; localTasks: number; byokTasks: number };

/**
 * Persistence port. Every method is async so a Postgres implementation can drop in (`DB_DRIVER=postgres`).
 * Implementations return copies; callers mutate only through the update methods.
 */
export interface Store {
  ping(): Promise<void>;
  /** Releases connections (Postgres). */
  close?(): Promise<void>;

  insertLead(lead: NewLead): Promise<LeadRow>;
  getLead(id: string): Promise<LeadRow | null>;
  findLeadByEmail(email: string): Promise<LeadRow | null>;
  findLeadByConfirmToken(token: string): Promise<LeadRow | null>;
  findLeadByInviteCode(code: string): Promise<LeadRow | null>;
  updateLead(id: string, patch: Partial<Omit<LeadRow, "id">>): Promise<LeadRow>;
  /** Newest first. */
  listLeads(filter: LeadListFilter): Promise<{ items: LeadRow[]; total: number }>;
  allLeads(): Promise<LeadRow[]>;

  insertProfile(profile: Profile): Promise<Profile>;
  getProfile(userId: string): Promise<Profile | null>;
  findProfileByEmail(email: string): Promise<Profile | null>;
  findProfileByLeadId(leadId: string): Promise<Profile | null>;
  updateProfile(userId: string, patch: Partial<Omit<Profile, "userId">>): Promise<Profile>;
  allProfiles(): Promise<Profile[]>;

  insertDevice(device: Omit<Device, "id"> & { id?: string }): Promise<Device>;
  getDevice(id: string): Promise<Device | null>;
  listDevices(userId: string): Promise<Device[]>;
  findDevicesByHash(deviceHash: string): Promise<Device[]>;
  updateDevice(id: string, patch: Partial<Omit<Device, "id" | "userId">>): Promise<Device>;
  deleteDevicesForUser(userId: string): Promise<void>;
  allDevices(): Promise<Device[]>;

  insertSubscription(sub: Omit<Subscription, "id"> & { id?: string }): Promise<Subscription>;
  findSubscriptionByProviderId(providerSubscriptionId: string): Promise<Subscription | null>;
  updateSubscription(id: string, patch: Partial<Omit<Subscription, "id" | "userId">>): Promise<Subscription>;
  /** Newest first. */
  listSubscriptions(userId: string): Promise<Subscription[]>;
  allSubscriptions(): Promise<Subscription[]>;

  addUsage(userId: string, date: string, delta: UsageDelta): Promise<void>;
  /** Ascending by date, `date >= sinceDate`. */
  listUsage(userId: string, sinceDate: string): Promise<UsageDay[]>;
  usageOn(date: string): Promise<UsageRow[]>;
  /** All users, `date >= sinceDate`. */
  usageSince(sinceDate: string): Promise<UsageRow[]>;
  deleteUsageForUser(userId: string): Promise<void>;

  insertNote(note: Omit<AdminNote, "id"> & { id?: string }): Promise<AdminNote>;
  /** Newest first. */
  listNotes(userId: string): Promise<AdminNote[]>;
  deleteNotesForUser(userId: string): Promise<void>;

  insertAudit(action: Omit<AdminAction, "id"> & { id?: string }): Promise<AdminAction>;
  /** Newest first. */
  listAudit(filter: { targetUser?: string; offset: number; limit: number }): Promise<{ items: AdminAction[]; total: number }>;

  /** Payments webhook idempotency. */
  hasProcessedEvent(eventId: string): Promise<boolean>;
  markEventProcessed(eventId: string): Promise<void>;
}
