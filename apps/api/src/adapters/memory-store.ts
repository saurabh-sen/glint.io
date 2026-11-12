import { randomUUID } from "node:crypto";
import type { AdminAction, AdminNote, Device, Profile, Subscription, UsageDay } from "@glint/shared";
import type { LeadListFilter, LeadRow, NewLead, Store, UsageDelta, UsageRow } from "./store";

const clone = <T>(v: T): T => structuredClone(v);
const byCreatedDesc = (a: { createdAt: string }, b: { createdAt: string }) => b.createdAt.localeCompare(a.createdAt);
/** Newest first; rows with equal timestamps keep newest-inserted first (Array.prototype.sort is stable). */
const newestFirst = <T extends { createdAt: string }>(rows: Iterable<T>) => [...rows].reverse().sort(byCreatedDesc);
const lc = (s: string) => s.toLowerCase();

function mustGet<T>(map: Map<string, T>, id: string, what: string): T {
  const v = map.get(id);
  if (!v) throw new Error(`${what} ${id} not found`);
  return v;
}

/** In-memory Store (DB_DRIVER=memory, the default). Data resets on restart. */
export class MemoryStore implements Store {
  private leads = new Map<string, LeadRow>();
  private profiles = new Map<string, Profile>();
  private devices = new Map<string, Device>();
  private subscriptions = new Map<string, Subscription>();
  private usage = new Map<string, UsageRow>(); // key userId|date
  private notes = new Map<string, AdminNote>();
  private audit = new Map<string, AdminAction>();
  private events = new Set<string>();

  async ping() {}

  async insertLead(lead: NewLead) {
    if (await this.findLeadByEmail(lead.email)) throw new Error("lead email already exists");
    const row: LeadRow = { ...lead, id: randomUUID(), createdAt: lead.createdAt ?? new Date().toISOString() };
    this.leads.set(row.id, row);
    return clone(row);
  }
  async getLead(id: string) {
    const l = this.leads.get(id);
    return l ? clone(l) : null;
  }
  private findLead(pred: (l: LeadRow) => boolean) {
    for (const l of this.leads.values()) if (pred(l)) return clone(l);
    return null;
  }
  async findLeadByEmail(email: string) {
    return this.findLead((l) => lc(l.email) === lc(email));
  }
  async findLeadByConfirmToken(token: string) {
    return this.findLead((l) => l.confirmToken === token);
  }
  async findLeadByInviteCode(code: string) {
    return this.findLead((l) => l.inviteCode !== null && lc(l.inviteCode) === lc(code));
  }
  async updateLead(id: string, patch: Partial<Omit<LeadRow, "id">>) {
    const l = mustGet(this.leads, id, "lead");
    Object.assign(l, clone(patch));
    return clone(l);
  }
  async listLeads(f: LeadListFilter) {
    const q = f.q ? lc(f.q) : undefined;
    const all = newestFirst(this.leads.values())
      .filter((l) => (!f.status || l.status === f.status) && (!f.macRam || l.macRam === f.macRam))
      .filter((l) => !f.createdSince || l.createdAt >= f.createdSince)
      .filter((l) => !q || lc(l.email).includes(q) || (l.name !== null && lc(l.name).includes(q)));
    return { items: clone(all.slice(f.offset, f.offset + f.limit)), total: all.length };
  }
  async allLeads() {
    return clone(newestFirst(this.leads.values()));
  }

  async insertProfile(p: Profile) {
    if (this.profiles.has(p.userId)) throw new Error("profile already exists");
    this.profiles.set(p.userId, clone(p));
    return clone(p);
  }
  async getProfile(userId: string) {
    const p = this.profiles.get(userId);
    return p ? clone(p) : null;
  }
  async findProfileByEmail(email: string) {
    for (const p of this.profiles.values()) if (lc(p.email) === lc(email)) return clone(p);
    return null;
  }
  async findProfileByLeadId(leadId: string) {
    for (const p of this.profiles.values()) if (p.leadId === leadId) return clone(p);
    return null;
  }
  async updateProfile(userId: string, patch: Partial<Omit<Profile, "userId">>) {
    const p = mustGet(this.profiles, userId, "profile");
    Object.assign(p, clone(patch));
    return clone(p);
  }
  async allProfiles() {
    return clone(newestFirst(this.profiles.values()));
  }

  async insertDevice(d: Omit<Device, "id"> & { id?: string }) {
    const row: Device = { ...d, id: d.id ?? randomUUID() };
    this.devices.set(row.id, row);
    return clone(row);
  }
  async getDevice(id: string) {
    const d = this.devices.get(id);
    return d ? clone(d) : null;
  }
  async listDevices(userId: string) {
    return clone(newestFirst(this.devices.values()).filter((d) => d.userId === userId));
  }
  async findDevicesByHash(hash: string) {
    return clone([...this.devices.values()].filter((d) => d.deviceHash === hash));
  }
  async updateDevice(id: string, patch: Partial<Omit<Device, "id" | "userId">>) {
    const d = mustGet(this.devices, id, "device");
    Object.assign(d, clone(patch));
    return clone(d);
  }
  async deleteDevicesForUser(userId: string) {
    for (const [id, d] of this.devices) if (d.userId === userId) this.devices.delete(id);
  }
  async allDevices() {
    return clone([...this.devices.values()]);
  }

  async insertSubscription(s: Omit<Subscription, "id"> & { id?: string }) {
    const row: Subscription = { ...s, id: s.id ?? randomUUID() };
    this.subscriptions.set(row.id, row);
    return clone(row);
  }
  async findSubscriptionByProviderId(pid: string) {
    for (const s of this.subscriptions.values()) if (s.providerSubscriptionId === pid) return clone(s);
    return null;
  }
  async updateSubscription(id: string, patch: Partial<Omit<Subscription, "id" | "userId">>) {
    const s = mustGet(this.subscriptions, id, "subscription");
    Object.assign(s, clone(patch));
    return clone(s);
  }
  async listSubscriptions(userId: string) {
    return clone(newestFirst(this.subscriptions.values()).filter((s) => s.userId === userId));
  }
  async allSubscriptions() {
    return clone([...this.subscriptions.values()]);
  }

  async addUsage(userId: string, date: string, delta: UsageDelta) {
    const key = `${userId}|${date}`;
    const row = this.usage.get(key) ?? { userId, date, tasks: 0, failures: 0, localTasks: 0, byokTasks: 0 };
    row.tasks += delta.tasks;
    row.failures += delta.failures;
    row.localTasks += delta.localTasks;
    row.byokTasks += delta.byokTasks;
    this.usage.set(key, row);
  }
  async listUsage(userId: string, sinceDate: string): Promise<UsageDay[]> {
    return [...this.usage.values()]
      .filter((u) => u.userId === userId && u.date >= sinceDate)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(({ userId: _u, ...day }) => ({ ...day }));
  }
  async usageOn(date: string) {
    return clone([...this.usage.values()].filter((u) => u.date === date));
  }
  async usageSince(sinceDate: string) {
    return clone([...this.usage.values()].filter((u) => u.date >= sinceDate));
  }
  async deleteUsageForUser(userId: string) {
    for (const [k, u] of this.usage) if (u.userId === userId) this.usage.delete(k);
  }

  async insertNote(n: Omit<AdminNote, "id"> & { id?: string }) {
    const row: AdminNote = { ...n, id: n.id ?? randomUUID() };
    this.notes.set(row.id, row);
    return clone(row);
  }
  async listNotes(userId: string) {
    return clone(newestFirst(this.notes.values()).filter((n) => n.userId === userId));
  }
  async deleteNotesForUser(userId: string) {
    for (const [id, n] of this.notes) if (n.userId === userId) this.notes.delete(id);
  }

  async insertAudit(a: Omit<AdminAction, "id"> & { id?: string }) {
    const row: AdminAction = { ...a, id: a.id ?? randomUUID() };
    this.audit.set(row.id, row);
    return clone(row);
  }
  async listAudit(f: { targetUser?: string; offset: number; limit: number }) {
    const all = newestFirst(this.audit.values()).filter((a) => f.targetUser === undefined || a.targetUser === f.targetUser);
    return { items: clone(all.slice(f.offset, f.offset + f.limit)), total: all.length };
  }

  async hasProcessedEvent(id: string) {
    return this.events.has(id);
  }
  async markEventProcessed(id: string) {
    this.events.add(id);
  }
}
