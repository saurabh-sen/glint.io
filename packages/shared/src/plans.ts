import { z } from "zod";

/** Plan the user picked at onboarding. */
export const Plan = z.enum(["none", "byok", "on_device"]);
export type Plan = z.infer<typeof Plan>;

/** Licence status for the On-device plan (7-day trial, then paid). */
export const LicenceStatus = z.enum(["none", "trialing", "active", "expired", "cancelled"]);
export type LicenceStatus = z.infer<typeof LicenceStatus>;

export const AccountStatus = z.enum(["active", "suspended", "deleted"]);
export type AccountStatus = z.infer<typeof AccountStatus>;

export const TRIAL_DAYS = 7;
export const MAX_DEVICES_PER_ACCOUNT = 2;
