import { CustomerActionRequest } from "@glint/shared";

/** Actions offered in the generic action form (revoke_device and delete have dedicated UIs). */
export const formActions = ["extend_trial", "reset_trial", "grant_comp", "change_plan", "suspend", "unsuspend", "resend_email"] as const;
export type FormAction = (typeof formActions)[number];

export const actionLabels: Record<CustomerActionRequest["action"], string> = {
  extend_trial: "Extend trial",
  reset_trial: "Reset trial",
  grant_comp: "Grant complimentary access",
  change_plan: "Change plan",
  revoke_device: "Revoke device",
  suspend: "Suspend account",
  unsuspend: "Unsuspend account",
  resend_email: "Resend email",
  delete: "Delete account",
};

export interface ActionFields {
  days: string;
  until: string; // yyyy-mm-dd from <input type="date">
  plan: string;
  template: string;
  reason: string;
}

export const emptyActionFields: ActionFields = { days: "7", until: "", plan: "on_device", template: "invite", reason: "" };

export type BuildResult = { ok: true; request: CustomerActionRequest } | { ok: false; error: string };

/**
 * Builds and validates a CustomerActionRequest. The UI requires a reason (>= 3 chars) on every action,
 * including `resend_email` where the contract makes it optional, so every admin action is audited.
 */
export function buildActionRequest(action: CustomerActionRequest["action"], f: ActionFields, extra: { deviceId?: string; confirmEmail?: string } = {}): BuildResult {
  const reason = f.reason.trim();
  if (reason.length < 3) return { ok: false, error: "Enter a reason (at least 3 characters)." };

  let candidate: unknown;
  switch (action) {
    case "extend_trial":
      candidate = { action, days: Number(f.days), reason };
      break;
    case "grant_comp": {
      if (!f.until) return { ok: false, error: "Pick an end date." };
      const until = new Date(`${f.until}T23:59:59Z`);
      if (Number.isNaN(until.getTime())) return { ok: false, error: "Pick a valid end date." };
      candidate = { action, until: until.toISOString(), reason };
      break;
    }
    case "change_plan":
      candidate = { action, plan: f.plan, reason };
      break;
    case "resend_email":
      candidate = { action, template: f.template, reason };
      break;
    case "revoke_device":
      candidate = { action, deviceId: extra.deviceId, reason };
      break;
    case "delete":
      candidate = { action, confirmEmail: extra.confirmEmail ?? "", reason };
      break;
    default:
      candidate = { action, reason };
  }
  const parsed = CustomerActionRequest.safeParse(candidate);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path.join(".");
    const msg = field === "days" ? "Days must be a whole number from 1 to 90." : `${field ? `${field}: ` : ""}${issue?.message ?? "Invalid input."}`;
    return { ok: false, error: msg };
  }
  return { ok: true, request: parsed.data };
}

/** One-line summary for the confirm dialog. */
export function describeAction(req: CustomerActionRequest): string {
  switch (req.action) {
    case "extend_trial":
      return `Extend the trial by ${req.days} day${req.days === 1 ? "" : "s"}.`;
    case "reset_trial":
      return "Reset the trial so it can be started again.";
    case "grant_comp":
      return `Grant free access until ${new Date(req.until).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.`;
    case "change_plan":
      return `Change the plan to ${req.plan === "byok" ? "Bring your own key" : "On-device"}.`;
    case "revoke_device":
      return "Revoke this device. The app on it stops working at its next licence check.";
    case "suspend":
      return "Suspend the account. The user is signed out and licences stop renewing.";
    case "unsuspend":
      return "Restore the account.";
    case "resend_email":
      return `Resend the "${req.template.replace("_", " ")}" email.`;
    case "delete":
      return "Permanently delete this account and its data.";
  }
}
