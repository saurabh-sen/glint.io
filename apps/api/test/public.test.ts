import { DownloadQuery, LeadPage, Ok } from "@glint/shared";
import { describe, expect, it } from "vitest";
import { placeholderBlob } from "../src/adapters/blob";
import { ADMIN, expectError, makeApp, toApi, waitlistBody } from "./helpers";

describe("waitlist", () => {
  it("accepts a valid signup, stores a pending lead and emails confirm + unsubscribe links", async () => {
    const t = await makeApp();
    const r = await t.req("POST", "/api/waitlist", { body: waitlistBody("New@Example.com", { utmSource: "x" }) });
    expect(Ok.parse(r.json)).toEqual({ ok: true });
    const leads = LeadPage.parse((await t.req("GET", "/api/admin/leads", { token: ADMIN })).json);
    expect(leads.total).toBe(1);
    expect(leads.items[0]).toMatchObject({ email: "new@example.com", status: "pending", utmSource: "x", macRam: "16" });
    expect(leads.items[0]).not.toHaveProperty("confirmToken");
    const [mail] = await t.outbox("new@example.com");
    expect(mail?.template).toBe("confirm");
    expect(mail?.links.some((l) => l.startsWith("http://web.test/confirm?token="))).toBe(true);
    expect(mail?.links.some((l) => l.startsWith("http://web.test/unsubscribe?token="))).toBe(true);
  });

  it("rejects invalid bodies with 400 validation_failed", async () => {
    const t = await makeApp();
    expectError(await t.req("POST", "/api/waitlist", { body: { email: "nope" } }), 400, "validation_failed");
    expectError(await t.req("POST", "/api/waitlist", { body: waitlistBody("a@b.co", { consent: false }) }), 400, "validation_failed");
    expectError(await t.req("POST", "/api/waitlist", { body: "{not json" }), 400, "validation_failed");
  });

  it("rejects a failed captcha", async () => {
    const t = await makeApp();
    expectError(await t.req("POST", "/api/waitlist", { body: waitlistBody("a@b.co", { turnstileToken: "bot" }) }), 400, "captcha_failed");
  });

  it("returns ok for duplicates without creating a second lead", async () => {
    const t = await makeApp();
    await t.req("POST", "/api/waitlist", { body: waitlistBody("dup@example.com") });
    const r = await t.req("POST", "/api/waitlist", { body: waitlistBody("DUP@example.com") });
    expect(Ok.parse(r.json).ok).toBe(true);
    expect(LeadPage.parse((await t.req("GET", "/api/admin/leads", { token: ADMIN })).json).total).toBe(1);
  });

  it("rate-limits per IP when enabled", async () => {
    const t = await makeApp({ config: { waitlistRateLimit: 2 } });
    const h = { "x-forwarded-for": "9.9.9.9" };
    await t.req("POST", "/api/waitlist", { body: waitlistBody("r1@example.com"), headers: h });
    await t.req("POST", "/api/waitlist", { body: waitlistBody("r2@example.com"), headers: h });
    expectError(await t.req("POST", "/api/waitlist", { body: waitlistBody("r3@example.com"), headers: h }), 429, "rate_limited");
    expect((await t.req("POST", "/api/waitlist", { body: waitlistBody("r4@example.com"), headers: { "x-forwarded-for": "1.1.1.1" } })).status).toBe(200);
  });

  it("confirms and unsubscribes via emailed links, and rejects bad tokens", async () => {
    const t = await makeApp();
    await t.req("POST", "/api/waitlist", { body: waitlistBody("c@example.com") });
    const [confirm, unsub] = (await t.outbox("c@example.com"))[0]!.links.map(toApi) as [string, string];
    expect(Ok.parse((await t.req("GET", confirm)).json).ok).toBe(true);
    expect(Ok.parse((await t.req("GET", confirm)).json).ok).toBe(true); // idempotent
    let lead = LeadPage.parse((await t.req("GET", "/api/admin/leads", { token: ADMIN })).json).items[0];
    expect(lead?.status).toBe("confirmed");
    expect(Ok.parse((await t.req("GET", unsub)).json).ok).toBe(true);
    lead = LeadPage.parse((await t.req("GET", "/api/admin/leads", { token: ADMIN })).json).items[0];
    expect(lead?.status).toBe("unsubscribed");
    expectError(await t.req("GET", "/api/waitlist/confirm?token=nope"), 400, "invalid_token");
    expectError(await t.req("GET", "/api/waitlist/unsubscribe?token=abc.def"), 400, "invalid_token");
    expectError(await t.req("GET", "/api/waitlist/confirm"), 400, "validation_failed");
  });

  it("renders HTML for browsers following email links", async () => {
    const t = await makeApp();
    await t.req("POST", "/api/waitlist", { body: waitlistBody("h@example.com") });
    const confirm = toApi((await t.outbox("h@example.com"))[0]!.links[0]!);
    const r = await t.req("GET", confirm, { headers: { accept: "text/html,application/xhtml+xml" } });
    expect(r.status).toBe(200);
    expect(r.text).toContain("<!doctype html>");
  });
});

describe("invite → download → signed blob", () => {
  it("emails a download link that redirects to a signed, expiring blob URL", async () => {
    const t = await makeApp();
    const { code } = await t.invitedLead("inv@example.com");
    expect(code).toMatch(/^GLINT-/);
    const mail = (await t.outbox("inv@example.com")).find((e) => e.template === "invite")!;
    const download = mail.links.find((l) => l.startsWith("http://web.test/download?code="))!;
    expect(DownloadQuery.parse({ code: new URL(download).searchParams.get("code") }).code).toBe(code);

    const r = await t.req("GET", toApi(download));
    expect(r.status).toBe(302);
    const blobUrl = r.headers.get("location")!;
    expect(blobUrl).toMatch(/\/api\/dev\/blob\/releases\/.+\.dmg\?expires=\d+&sig=[0-9a-f]+$/);

    const blob = await t.req("GET", blobUrl);
    expect(blob.status).toBe(200);
    expect(blob.text).toBe(placeholderBlob(new URL(blobUrl).pathname.replace("/api/dev/blob/", "")).toString());

    expectError(await t.req("GET", blobUrl.replace(/sig=[0-9a-f]{4}/, "sig=0000")), 403, "invalid_signature");
    t.clock.advance(16 * 60 * 1000);
    expectError(await t.req("GET", blobUrl), 403, "link_expired");
    expectError(await t.req("GET", "/api/download?code=GLINT-NOPE-NOPE"), 404, "invalid_code");
  });
});

describe("misc", () => {
  it("returns ApiError for unknown routes and serves health", async () => {
    const t = await makeApp();
    expectError(await t.req("GET", "/api/nope"), 404, "not_found");
    expect((await t.req("GET", "/health")).json).toEqual({ ok: true });
  });

  it("allows CORS from the web origin and Tauri origins with Authorization", async () => {
    const t = await makeApp();
    for (const origin of ["http://web.test", "tauri://localhost", "http://tauri.localhost", "http://localhost:1420"]) {
      const r = await t.req("OPTIONS", "/api/me", {
        headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
      });
      expect(r.headers.get("access-control-allow-origin")).toBe(origin);
      expect(r.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
    }
    const bad = await t.req("OPTIONS", "/api/me", { headers: { origin: "https://evil.test", "access-control-request-method": "GET" } });
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });
});
