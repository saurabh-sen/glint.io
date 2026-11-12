import { Hono } from "hono";
import {
  ChoosePlanRequest,
  ChoosePlanResponse,
  CheckoutResponse,
  DeviceRegisterRequest,
  DeviceRegisterResponse,
  HeartbeatRequest,
  LicenceTokenRequest,
  LicenceTokenResponse,
  MAX_DEVICES_PER_ACCOUNT,
  SessionRequest,
  SessionResponse,
  TRIAL_DAYS,
  TrialStartResponse,
  TrialStartRequest,
  type Device,
  type Ok,
  type Profile,
} from "@glint/shared";
import type { Deps } from "../deps";
import { hasActiveSubscription, licenceState } from "../domain/customers";
import { sendWelcome } from "../domain/emails";
import { conflict, forbidden, notFound, validate } from "../lib/errors";
import { ensureNotSuspended, newProfile, requireProfile, requireUser, type AppEnv } from "../lib/http";
import { DAY_MS, addDays, dateKey } from "../lib/time";

export function desktopRoutes(deps: Deps) {
  const r = new Hono<AppEnv>();
  const { store } = deps;
  const auth = requireUser(deps);
  const withProfile = requireProfile(deps);

  /** The caller's own, non-revoked device with this hash. */
  async function ownDevice(userId: string, deviceHash: string): Promise<Device> {
    const device = (await store.listDevices(userId)).find((d) => d.deviceHash === deviceHash);
    if (!device) throw notFound("device_not_registered", "Register this device first: POST /api/devices/register");
    if (device.revoked) throw forbidden("device_revoked", "This device was revoked for this account");
    return device;
  }

  r.post("/session", auth, validate("json", SessionRequest), async (c) => {
    const user = c.var.user;
    const existing = await store.getProfile(user.uid);
    if (existing) {
      if (existing.status === "deleted") throw forbidden("account_deleted", "This account was deleted");
      return c.json(SessionResponse.parse({ profile: existing }));
    }
    if (await store.findProfileByEmail(user.email)) throw conflict("email_in_use", "This email belongs to another account");
    const now = deps.now();
    let profile: Profile;
    if (user.admin) {
      profile = await store.insertProfile(newProfile(user, "admin", null, now));
    } else {
      const code = c.req.valid("json").inviteCode?.trim();
      if (!code) throw forbidden("invite_required", "An invite code is required the first time you sign in");
      const lead = await store.findLeadByInviteCode(code);
      if (!lead || (lead.status !== "invited" && lead.status !== "joined")) throw forbidden("invalid_invite", "Invite code not valid");
      if (await store.findProfileByLeadId(lead.id)) throw conflict("invite_already_used", "This invite code was already used");
      profile = await store.insertProfile(newProfile(user, "user", lead.id, now));
      await store.updateLead(lead.id, { status: "joined" });
      await sendWelcome(deps, profile);
    }
    return c.json(SessionResponse.parse({ profile }));
  });

  r.get("/me", auth, withProfile, (c) => c.json(SessionResponse.parse({ profile: c.var.profile })));

  r.post("/devices/register", auth, withProfile, validate("json", DeviceRegisterRequest), async (c) => {
    const body = c.req.valid("json");
    const userId = c.var.profile.userId;
    const now = deps.now().toISOString();
    const mine = await store.listDevices(userId);
    const fields = {
      macChip: body.macChip ?? null,
      ramGb: body.ramGb ?? null,
      osVersion: body.osVersion ?? null,
      appVersion: body.appVersion ?? null,
    };
    const existing = mine.find((d) => d.deviceHash === body.deviceHash);
    if (existing) {
      if (existing.revoked) throw forbidden("device_revoked", "This device was revoked for this account");
      const device = await store.updateDevice(existing.id, {
        macChip: fields.macChip ?? existing.macChip,
        ramGb: fields.ramGb ?? existing.ramGb,
        osVersion: fields.osVersion ?? existing.osVersion,
        appVersion: fields.appVersion ?? existing.appVersion,
        lastSeenAt: now,
      });
      return c.json(DeviceRegisterResponse.parse({ device }));
    }
    const active = mine.filter((d) => !d.revoked);
    if (active.length >= MAX_DEVICES_PER_ACCOUNT) {
      throw conflict("device_limit", `At most ${MAX_DEVICES_PER_ACCOUNT} active devices per account`, {
        max: MAX_DEVICES_PER_ACCOUNT,
        devices: active.map((d) => ({ id: d.id, macChip: d.macChip, lastSeenAt: d.lastSeenAt })),
      });
    }
    const trialUsed = (await store.findDevicesByHash(body.deviceHash)).some((d) => d.trialUsed);
    const device = await store.insertDevice({
      userId,
      deviceHash: body.deviceHash,
      ...fields,
      modelTier: null,
      trialUsed,
      revoked: false,
      lastSeenAt: now,
      createdAt: now,
    });
    return c.json(DeviceRegisterResponse.parse({ device }));
  });

  r.post("/devices/heartbeat", auth, withProfile, validate("json", HeartbeatRequest), async (c) => {
    const body = c.req.valid("json");
    const device = await ownDevice(c.var.profile.userId, body.deviceHash);
    const now = deps.now();
    await store.updateDevice(device.id, {
      lastSeenAt: now.toISOString(),
      appVersion: body.appVersion,
      modelTier: body.modelTier ?? device.modelTier,
    });
    // Counts are deltas since the previous heartbeat; summed into today's UTC row.
    await store.addUsage(c.var.profile.userId, dateKey(now), {
      tasks: body.tasks,
      failures: body.failures,
      localTasks: body.localTasks,
      byokTasks: body.byokTasks,
    });
    return c.json<Ok>({ ok: true });
  });

  r.post("/plan", auth, withProfile, validate("json", ChoosePlanRequest), async (c) => {
    const profile = await store.updateProfile(c.var.profile.userId, { plan: c.req.valid("json").plan });
    return c.json(ChoosePlanResponse.parse({ profile }));
  });

  r.post("/trial/start", auth, withProfile, validate("json", TrialStartRequest), async (c) => {
    const profile = c.var.profile;
    ensureNotSuspended(profile);
    const { deviceHash } = c.req.valid("json");
    const device = await ownDevice(profile.userId, deviceHash);
    if (profile.trialStartedAt !== null) throw conflict("trial_already_used", "This account already used its trial", { reason: "account" });
    if ((await store.findDevicesByHash(deviceHash)).some((d) => d.trialUsed)) {
      throw conflict("trial_already_used", "This Mac already used a trial", { reason: "device" });
    }
    const now = deps.now();
    const trialEndsAt = addDays(now, TRIAL_DAYS).toISOString();
    await store.updateProfile(profile.userId, { trialStartedAt: now.toISOString(), trialEndsAt, plan: "on_device" });
    await store.updateDevice(device.id, { trialUsed: true });
    return c.json(TrialStartResponse.parse({ trialEndsAt }));
  });

  r.post("/licence/token", auth, withProfile, validate("json", LicenceTokenRequest), async (c) => {
    const profile = c.var.profile;
    ensureNotSuspended(profile);
    const { deviceHash } = c.req.valid("json");
    const device = await ownDevice(profile.userId, deviceHash);
    const now = deps.now();
    const subs = await store.listSubscriptions(profile.userId);
    const state = licenceState(profile, subs, now);
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + Math.round((deps.config.licenceTtlDays * DAY_MS) / 1000);
    const token = deps.licence.sign({
      sub: profile.userId,
      device: deviceHash,
      plan: profile.plan,
      status: state.status,
      trialEndsAt: profile.trialEndsAt,
      features: state.features,
      iat,
      exp,
    });
    await store.updateDevice(device.id, { lastSeenAt: now.toISOString() });
    return c.json(
      LicenceTokenResponse.parse({
        token,
        publicKey: deps.licence.publicKeyBase64,
        status: state.status,
        expiresAt: new Date(exp * 1000).toISOString(),
      }),
    );
  });

  r.post("/checkout", auth, withProfile, async (c) => {
    const profile = c.var.profile;
    ensureNotSuspended(profile);
    if (hasActiveSubscription(await store.listSubscriptions(profile.userId))) {
      throw conflict("already_subscribed", "This account already has an active subscription");
    }
    const { url } = await deps.payments.createCheckout({ userId: profile.userId, email: profile.email });
    return c.json(CheckoutResponse.parse({ url }));
  });

  return r;
}
