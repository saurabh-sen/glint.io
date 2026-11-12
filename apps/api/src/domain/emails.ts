import { createHmac, timingSafeEqual } from "node:crypto";
import type { Profile } from "@glint/shared";
import type { LeadRow } from "../adapters/store";
import type { Deps } from "../deps";

/** Stateless unsubscribe token: `<leadId>.<hmac>`, so it never expires and needs no column. */
export function unsubscribeToken(secret: string, leadId: string) {
  return `${leadId}.${createHmac("sha256", secret).update(`unsubscribe:${leadId}`).digest("base64url").slice(0, 32)}`;
}

export function leadIdFromUnsubscribeToken(secret: string, token: string): string | null {
  const leadId = token.split(".")[0];
  if (!leadId) return null;
  const a = Buffer.from(unsubscribeToken(secret, leadId));
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b) ? leadId : null;
}

const footer = (unsubscribe: string) => `\n\n—\nGlint · Unsubscribe: ${unsubscribe}`;

/** Email links go to the web pages (apps/web: /confirm, /unsubscribe, /download), which call the API. */
export function links(deps: Deps) {
  const { webOrigin, tokenSecret } = deps.config;
  return {
    confirm: (token: string) => `${webOrigin}/confirm?token=${encodeURIComponent(token)}`,
    unsubscribe: (leadId: string) => `${webOrigin}/unsubscribe?token=${encodeURIComponent(unsubscribeToken(tokenSecret, leadId))}`,
    download: (code: string) => `${webOrigin}/download?code=${encodeURIComponent(code)}`,
    web: webOrigin,
    signIn: (email: string) => `${webOrigin}/signin?email=${encodeURIComponent(email)}`,
  };
}

export async function sendConfirmation(deps: Deps, lead: LeadRow) {
  const l = links(deps);
  const confirm = l.confirm(lead.confirmToken ?? "");
  const unsub = l.unsubscribe(lead.id);
  await deps.mailer.send({
    to: lead.email,
    template: "confirm",
    subject: "Confirm your spot on the Glint waitlist",
    text: `Hi${lead.name ? ` ${lead.name}` : ""},\n\nConfirm your email to stay on the Glint beta waitlist:\n${confirm}${footer(unsub)}`,
    links: [confirm, unsub],
  });
}

export async function sendInvite(deps: Deps, lead: LeadRow) {
  const l = links(deps);
  const code = lead.inviteCode ?? "";
  const download = l.download(code);
  const unsub = l.unsubscribe(lead.id);
  await deps.mailer.send({
    to: lead.email,
    template: "invite",
    subject: "You're in: your Glint beta invite",
    text: `Your Glint beta invite code: ${code}\n\nDownload Glint for macOS:\n${download}\n\nOpen the app, sign in, and enter your code.${footer(unsub)}`,
    links: [download, unsub],
  });
}

export async function sendWelcome(deps: Deps, profile: Profile) {
  const l = links(deps);
  await deps.mailer.send({
    to: profile.email,
    template: "welcome",
    subject: "Welcome to Glint",
    text: `Welcome to the Glint beta. Press Option+Space anywhere to ask Glint for help.\n${l.web}`,
    links: [l.web],
  });
}

export async function sendMagicLink(deps: Deps, profile: Profile) {
  const link = links(deps).signIn(profile.email);
  await deps.mailer.send({
    to: profile.email,
    template: "magic_link",
    subject: "Your Glint sign-in link",
    text: `Sign in to Glint:\n${link}\n\n(Placeholder: real magic links come from Firebase Auth.)`,
    links: [link],
  });
}
