import { describe, expect, it, vi } from "vitest";
import { leadPageFixture, statsFixture, jsonResponse } from "@/test/fixtures";
import { ApiClientError, API_URL, createApiClient, errorMessage } from "./api";

function client(fetchImpl: typeof fetch, token: string | null = "dev:u:a@b.co:admin") {
  return createApiClient({ baseUrl: "http://api.test/", getToken: () => token, fetch: fetchImpl });
}

describe("api client", () => {
  it("reads the base URL from NEXT_PUBLIC_API_URL", () => {
    expect(API_URL).toBe("http://api.test");
  });

  it("parses a successful response with the shared schema and sends the bearer token", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(statsFixture));
    const stats = await client(fetchMock).stats();
    expect(stats.mrrMinor).toBe(statsFixture.mrrMinor);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://api.test/api/admin/stats");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer dev:u:a@b.co:admin");
  });

  it("builds list query strings and skips empty values", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse(leadPageFixture));
    await client(fetchMock).leads({ page: 2, pageSize: 25, q: "", status: "confirmed", macRam: undefined });
    expect(fetchMock.mock.calls[0][0]).toBe("http://api.test/api/admin/leads?page=2&pageSize=25&status=confirmed");
  });

  it("surfaces ApiError code and message from non-2xx responses", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ error: { code: "forbidden", message: "Admins only" } }, 403));
    const err = await client(fetchMock).stats().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ status: 403, code: "forbidden", message: "Admins only" });
    expect(errorMessage(err)).toBe("Admins only");
  });

  it("falls back to a generic error when the error body is not an ApiError", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("boom", { status: 502 }));
    await expect(client(fetchMock).stats()).rejects.toMatchObject({ status: 502, code: "http_error" });
  });

  it("rejects responses that don't match the schema", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ nope: true }));
    await expect(client(fetchMock).stats()).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("maps network failures to a readable error", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(client(fetchMock).confirmEmail("t")).rejects.toMatchObject({ code: "network_error" });
  });

  it("refuses admin calls without a session and never hits the network", async () => {
    const fetchMock = vi.fn();
    await expect(client(fetchMock as unknown as typeof fetch, null).stats()).rejects.toMatchObject({ status: 401, code: "unauthorized" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("validates the waitlist body client-side before posting", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
    const c = client(fetchMock);
    await expect(c.joinWaitlist({ email: "bad", consent: true, turnstileToken: "dev-ok" })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(c.joinWaitlist({ email: "a@b.co", consent: true, turnstileToken: "dev-ok" })).resolves.toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({ email: "a@b.co", consent: true });
  });

  it("encodes path params and builds the download URL", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }));
    const c = client(fetchMock);
    await c.resendConfirmation("a/b");
    expect(fetchMock.mock.calls[0][0]).toBe("http://api.test/api/admin/leads/a%2Fb/resend-confirmation");
    expect(c.downloadUrl("INV 1")).toBe("http://api.test/api/download?code=INV+1");
  });
});
