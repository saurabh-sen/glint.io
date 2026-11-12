import { describe, expect, it } from "vitest";
import { buildActionRequest, emptyActionFields } from "./customer-actions";

const f = (patch: Partial<typeof emptyActionFields>) => ({ ...emptyActionFields, ...patch });

describe("buildActionRequest", () => {
  it("requires a reason", () => {
    expect(buildActionRequest("suspend", f({ reason: " " }))).toEqual({ ok: false, error: expect.stringContaining("reason") });
  });

  it("builds extend_trial and validates the day range", () => {
    expect(buildActionRequest("extend_trial", f({ days: "3", reason: "support" }))).toEqual({
      ok: true,
      request: { action: "extend_trial", days: 3, reason: "support" },
    });
    expect(buildActionRequest("extend_trial", f({ days: "120", reason: "support" })).ok).toBe(false);
  });

  it("converts grant_comp dates to offset ISO timestamps", () => {
    const r = buildActionRequest("grant_comp", f({ until: "2026-12-31", reason: "friend" }));
    expect(r).toEqual({ ok: true, request: { action: "grant_comp", until: "2026-12-31T23:59:59.000Z", reason: "friend" } });
    expect(buildActionRequest("grant_comp", f({ reason: "friend" })).ok).toBe(false);
  });

  it("sends the reason with resend_email", () => {
    expect(buildActionRequest("resend_email", f({ template: "welcome", reason: "lost it" }))).toEqual({
      ok: true,
      request: { action: "resend_email", template: "welcome", reason: "lost it" },
    });
  });

  it("builds revoke_device and delete", () => {
    expect(buildActionRequest("revoke_device", f({ reason: "lost mac" }), { deviceId: "dev_1" })).toEqual({
      ok: true,
      request: { action: "revoke_device", deviceId: "dev_1", reason: "lost mac" },
    });
    expect(buildActionRequest("delete", f({ reason: "gdpr" }), { confirmEmail: "a@b.co" })).toEqual({
      ok: true,
      request: { action: "delete", confirmEmail: "a@b.co", reason: "gdpr" },
    });
  });
});
