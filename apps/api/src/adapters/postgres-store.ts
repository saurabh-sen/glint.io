import pg from "pg";
import type { AdminAction, AdminNote, Device, Profile, Subscription, UsageDay } from "@glint/shared";
import type { LeadListFilter, LeadRow, NewLead, Store, UsageDelta, UsageRow } from "./store";

const { Pool, types } = pg;

/** Timestamps come back as ISO strings (like the wire format), dates as YYYY-MM-DD, counts as numbers. */
const typeParsers = {
  getTypeParser(oid: number, format?: "text" | "binary") {
    const base = types.getTypeParser(oid, format as "text");
    if (oid === types.builtins.TIMESTAMPTZ) return (v: string) => (base(v) as Date).toISOString();
    if (oid === types.builtins.DATE) return (v: string) => v;
    if (oid === types.builtins.INT8) return (v: string) => Number(v);
    return base;
  },
};

/** camelCase field → snake_case column, per table. Only mapped fields are read or written. */
type Columns = Record<string, string>;

const LEAD: Columns = {
  id: "id",
  email: "email",
  name: "name",
  useCase: "use_case",
  macChip: "mac_chip",
  macRam: "mac_ram",
  utmSource: "utm_source",
  utmCampaign: "utm_campaign",
  referrer: "referrer",
  consentAt: "consent_at",
  status: "status",
  confirmToken: "confirm_token",
  inviteCode: "invite_code",
  invitedAt: "invited_at",
  createdAt: "created_at",
};
const PROFILE: Columns = {
  userId: "user_id",
  email: "email",
  leadId: "lead_id",
  plan: "plan",
  role: "role",
  status: "status",
  trialStartedAt: "trial_started_at",
  trialEndsAt: "trial_ends_at",
  trialExtendedDays: "trial_extended_days",
  compUntil: "comp_until",
  createdAt: "created_at",
};
const DEVICE: Columns = {
  id: "id",
  userId: "user_id",
  deviceHash: "device_hash",
  macChip: "mac_chip",
  ramGb: "ram_gb",
  osVersion: "os_version",
  appVersion: "app_version",
  modelTier: "model_tier",
  trialUsed: "trial_used",
  revoked: "revoked",
  lastSeenAt: "last_seen_at",
  createdAt: "created_at",
};
const SUBSCRIPTION: Columns = {
  id: "id",
  userId: "user_id",
  provider: "provider",
  providerSubscriptionId: "provider_subscription_id",
  status: "status",
  plan: "plan",
  price: "price",
  currency: "currency",
  currentPeriodEnd: "current_period_end",
  createdAt: "created_at",
};
const NOTE: Columns = { id: "id", userId: "user_id", adminId: "admin_id", text: "text", createdAt: "created_at" };
const AUDIT: Columns = {
  id: "id",
  adminId: "admin_id",
  action: "action",
  targetUser: "target_user",
  reason: "reason",
  payload: "payload",
  createdAt: "created_at",
};
const JSON_COLUMNS = new Set(["payload"]);
const NEWEST_FIRST = "order by created_at desc, seq desc";
/** uuid columns reject other strings; an id that can't be a uuid simply matches nothing. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (id: string) => UUID.test(id);

const select = (cols: Columns) => Object.entries(cols).map(([f, c]) => (f === c ? c : `${c} as "${f}"`)).join(", ");
const toDb = (col: string, v: unknown) => (JSON_COLUMNS.has(col) && v !== null ? JSON.stringify(v) : v);
/** Escapes LIKE wildcards so user search text matches literally. */
const likeContains = (q: string) => `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

export type PostgresStoreOptions = {
  connectionString: string;
  /** Search path schema (tests run each app in its own schema). */
  schema?: string;
  max?: number;
};

/** Postgres Store (DB_DRIVER=postgres). Schema: db/migrations, applied with `pnpm db:migrate`. */
export class PostgresStore implements Store {
  private pool: pg.Pool;

  constructor(opts: PostgresStoreOptions) {
    this.pool = new Pool({
      connectionString: opts.connectionString,
      max: opts.max ?? 10,
      types: typeParsers,
      options: opts.schema ? `-c search_path=${opts.schema},public` : undefined,
    });
  }

  async close() {
    await this.pool.end();
  }

  private async rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.pool.query(sql, params)).rows as T[];
  }
  private async one<T>(sql: string, params: unknown[] = []): Promise<T | null> {
    return (await this.rows<T>(sql, params))[0] ?? null;
  }

  private async insert<T>(table: string, cols: Columns, values: Record<string, unknown>): Promise<T> {
    const entries = Object.entries(cols).filter(([f]) => values[f] !== undefined);
    const sql = `insert into ${table} (${entries.map(([, c]) => c).join(", ")})
      values (${entries.map((_, i) => `$${i + 1}`).join(", ")}) returning ${select(cols)}`;
    return (await this.one<T>(sql, entries.map(([f, c]) => toDb(c, values[f]))))!;
  }

  private async update<T>(table: string, cols: Columns, key: string, id: string, patch: Record<string, unknown>, what: string): Promise<T> {
    const entries = Object.entries(cols).filter(([f, c]) => f !== key && c !== cols[key] && patch[f] !== undefined);
    const sets = entries.map(([, c], i) => `${c} = $${i + 2}`);
    if (table === "subscriptions") sets.push("updated_at = now()");
    const sql = sets.length
      ? `update ${table} set ${sets.join(", ")} where ${cols[key]} = $1 returning ${select(cols)}`
      : `select ${select(cols)} from ${table} where ${cols[key]} = $1`;
    if (cols[key] === "id" && !isUuid(id)) throw new Error(`${what} ${id} not found`);
    const row = await this.one<T>(sql, [id, ...entries.map(([f, c]) => toDb(c, patch[f]))]);
    if (!row) throw new Error(`${what} ${id} not found`);
    return row;
  }

  async ping() {
    await this.pool.query("select 1");
  }

  /* ----------------------------- leads ----------------------------- */
  async insertLead(lead: NewLead) {
    return this.insert<LeadRow>("leads", LEAD, lead);
  }
  async getLead(id: string) {
    if (!isUuid(id)) return null;
    return this.one<LeadRow>(`select ${select(LEAD)} from leads where id = $1`, [id]);
  }
  async findLeadByEmail(email: string) {
    return this.one<LeadRow>(`select ${select(LEAD)} from leads where email = $1`, [email]);
  }
  async findLeadByConfirmToken(token: string) {
    return this.one<LeadRow>(`select ${select(LEAD)} from leads where confirm_token = $1`, [token]);
  }
  async findLeadByInviteCode(code: string) {
    return this.one<LeadRow>(`select ${select(LEAD)} from leads where lower(invite_code) = lower($1)`, [code]);
  }
  async updateLead(id: string, patch: Partial<Omit<LeadRow, "id">>) {
    return this.update<LeadRow>("leads", LEAD, "id", id, patch, "lead");
  }
  async listLeads(f: LeadListFilter) {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replaceAll("?", `$${params.length}`));
    };
    if (f.status) add("status = ?", f.status);
    if (f.macRam) add("mac_ram = ?", f.macRam);
    if (f.createdSince) add("created_at >= ?", f.createdSince);
    if (f.q) add("(email ilike ? or name ilike ?)", likeContains(f.q));
    const cond = where.length ? `where ${where.join(" and ")}` : "";
    const [items, count] = await Promise.all([
      this.rows<LeadRow>(
        `select ${select(LEAD)} from leads ${cond} ${NEWEST_FIRST} offset $${params.length + 1} limit $${params.length + 2}`,
        [...params, f.offset, f.limit],
      ),
      this.one<{ total: number }>(`select count(*) as total from leads ${cond}`, params),
    ]);
    return { items, total: count?.total ?? 0 };
  }
  async allLeads() {
    return this.rows<LeadRow>(`select ${select(LEAD)} from leads ${NEWEST_FIRST}`);
  }

  /* ---------------------------- profiles ---------------------------- */
  async insertProfile(p: Profile) {
    return this.insert<Profile>("profiles", PROFILE, p);
  }
  async getProfile(userId: string) {
    return this.one<Profile>(`select ${select(PROFILE)} from profiles where user_id = $1`, [userId]);
  }
  async findProfileByEmail(email: string) {
    return this.one<Profile>(`select ${select(PROFILE)} from profiles where email = $1`, [email]);
  }
  async findProfileByLeadId(leadId: string) {
    if (!isUuid(leadId)) return null;
    return this.one<Profile>(`select ${select(PROFILE)} from profiles where lead_id = $1`, [leadId]);
  }
  async updateProfile(userId: string, patch: Partial<Omit<Profile, "userId">>) {
    return this.update<Profile>("profiles", PROFILE, "userId", userId, patch, "profile");
  }
  async allProfiles() {
    return this.rows<Profile>(`select ${select(PROFILE)} from profiles ${NEWEST_FIRST}`);
  }

  /* ----------------------------- devices ----------------------------- */
  async insertDevice(d: Omit<Device, "id"> & { id?: string }) {
    return this.insert<Device>("devices", DEVICE, d);
  }
  async getDevice(id: string) {
    if (!isUuid(id)) return null;
    return this.one<Device>(`select ${select(DEVICE)} from devices where id = $1`, [id]);
  }
  async listDevices(userId: string) {
    return this.rows<Device>(`select ${select(DEVICE)} from devices where user_id = $1 ${NEWEST_FIRST}`, [userId]);
  }
  async findDevicesByHash(hash: string) {
    return this.rows<Device>(`select ${select(DEVICE)} from devices where device_hash = $1 order by seq`, [hash]);
  }
  async updateDevice(id: string, patch: Partial<Omit<Device, "id" | "userId">>) {
    return this.update<Device>("devices", DEVICE, "id", id, patch, "device");
  }
  async deleteDevicesForUser(userId: string) {
    await this.pool.query("delete from devices where user_id = $1", [userId]);
  }
  async allDevices() {
    return this.rows<Device>(`select ${select(DEVICE)} from devices order by seq`);
  }

  /* -------------------------- subscriptions -------------------------- */
  async insertSubscription(s: Omit<Subscription, "id"> & { id?: string }) {
    return this.insert<Subscription>("subscriptions", SUBSCRIPTION, s);
  }
  async findSubscriptionByProviderId(pid: string) {
    return this.one<Subscription>(`select ${select(SUBSCRIPTION)} from subscriptions where provider_subscription_id = $1`, [pid]);
  }
  async updateSubscription(id: string, patch: Partial<Omit<Subscription, "id" | "userId">>) {
    return this.update<Subscription>("subscriptions", SUBSCRIPTION, "id", id, patch, "subscription");
  }
  async listSubscriptions(userId: string) {
    return this.rows<Subscription>(`select ${select(SUBSCRIPTION)} from subscriptions where user_id = $1 ${NEWEST_FIRST}`, [userId]);
  }
  async allSubscriptions() {
    return this.rows<Subscription>(`select ${select(SUBSCRIPTION)} from subscriptions order by seq`);
  }

  /* ------------------------------ usage ------------------------------ */
  async addUsage(userId: string, date: string, d: UsageDelta) {
    await this.pool.query(
      `insert into usage_daily (user_id, date, tasks, failures, local_tasks, byok_tasks) values ($1, $2, $3, $4, $5, $6)
       on conflict (user_id, date) do update set
         tasks = usage_daily.tasks + excluded.tasks,
         failures = usage_daily.failures + excluded.failures,
         local_tasks = usage_daily.local_tasks + excluded.local_tasks,
         byok_tasks = usage_daily.byok_tasks + excluded.byok_tasks`,
      [userId, date, d.tasks, d.failures, d.localTasks, d.byokTasks],
    );
  }
  private static USAGE = `date, tasks, failures, local_tasks as "localTasks", byok_tasks as "byokTasks"`;
  async listUsage(userId: string, sinceDate: string) {
    return this.rows<UsageDay>(`select ${PostgresStore.USAGE} from usage_daily where user_id = $1 and date >= $2 order by date`, [userId, sinceDate]);
  }
  async usageOn(date: string) {
    return this.rows<UsageRow>(`select user_id as "userId", ${PostgresStore.USAGE} from usage_daily where date = $1`, [date]);
  }
  async usageSince(sinceDate: string) {
    return this.rows<UsageRow>(`select user_id as "userId", ${PostgresStore.USAGE} from usage_daily where date >= $1`, [sinceDate]);
  }
  async deleteUsageForUser(userId: string) {
    await this.pool.query("delete from usage_daily where user_id = $1", [userId]);
  }

  /* ------------------------------ notes ------------------------------ */
  async insertNote(n: Omit<AdminNote, "id"> & { id?: string }) {
    return this.insert<AdminNote>("admin_notes", NOTE, n);
  }
  async listNotes(userId: string) {
    return this.rows<AdminNote>(`select ${select(NOTE)} from admin_notes where user_id = $1 ${NEWEST_FIRST}`, [userId]);
  }
  async deleteNotesForUser(userId: string) {
    await this.pool.query("delete from admin_notes where user_id = $1", [userId]);
  }

  /* ------------------------------ audit ------------------------------ */
  async insertAudit(a: Omit<AdminAction, "id"> & { id?: string }) {
    return this.insert<AdminAction>("admin_actions", AUDIT, a);
  }
  async listAudit(f: { targetUser?: string; offset: number; limit: number }) {
    const cond = f.targetUser === undefined ? "" : "where target_user = $3";
    const params = f.targetUser === undefined ? [] : [f.targetUser];
    const [items, count] = await Promise.all([
      this.rows<AdminAction>(`select ${select(AUDIT)} from admin_actions ${cond} ${NEWEST_FIRST} offset $1 limit $2`, [f.offset, f.limit, ...params]),
      this.one<{ total: number }>(`select count(*) as total from admin_actions ${cond.replace("$3", "$1")}`, params),
    ]);
    return { items, total: count?.total ?? 0 };
  }

  /* ----------------------------- payments ----------------------------- */
  async hasProcessedEvent(eventId: string) {
    return (await this.one(`select 1 from processed_events where event_id = $1`, [eventId])) !== null;
  }
  async markEventProcessed(eventId: string) {
    await this.pool.query("insert into processed_events (event_id) values ($1) on conflict do nothing", [eventId]);
  }
}
