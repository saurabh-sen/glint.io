import { z } from "zod";

export const LeadStatus = z.enum(["pending", "confirmed", "invited", "joined", "unsubscribed"]);
export type LeadStatus = z.infer<typeof LeadStatus>;

export const MacRam = z.enum(["8", "16", "24", "32+", "unknown"]);
export type MacRam = z.infer<typeof MacRam>;

/** Body of POST /api/waitlist, shared by the landing page form and the API. */
export const WaitlistRequest = z.object({
  email: z.email().max(254),
  name: z.string().trim().max(100).optional(),
  useCase: z.string().trim().max(500).optional(),
  macChip: z.string().trim().max(50).optional(),
  macRam: MacRam.optional(),
  consent: z.literal(true),
  turnstileToken: z.string().min(1),
  utmSource: z.string().max(100).optional(),
  utmCampaign: z.string().max(100).optional(),
});
export type WaitlistRequest = z.infer<typeof WaitlistRequest>;

export const WaitlistResponse = z.object({ ok: z.literal(true) });
export type WaitlistResponse = z.infer<typeof WaitlistResponse>;
