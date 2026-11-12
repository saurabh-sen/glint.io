import { devToken } from "@glint/shared";
import { describe, expect, it, vi } from "vitest";
import { SESSION_KEY, getSession, getToken, signIn, signOut, uidFromEmail } from "./auth";

describe("placeholder auth", () => {
  it("derives a stable, colon-free uid from the email", () => {
    expect(uidFromEmail("Ada.Lovelace+x@Example.com")).toBe("dev-ada-lovelace-x-example-com");
    expect(uidFromEmail("a@b.co")).not.toContain(":");
  });

  it("signs in with any password and stores a dev admin token", async () => {
    const s = await signIn(" ada@example.com ", "anything");
    expect(s.token).toBe(devToken("dev-ada-example-com", "ada@example.com", true));
    expect(s.token.endsWith(":admin")).toBe(true);
    expect(getToken()).toBe(s.token);
    expect(JSON.parse(window.localStorage.getItem(SESSION_KEY)!)).toMatchObject({ email: "ada@example.com" });
  });

  it("rejects an invalid email or empty password", async () => {
    await expect(signIn("nope", "x")).rejects.toThrow();
    await expect(signIn("a@b.co", "")).rejects.toThrow();
    expect(getToken()).toBeNull();
  });

  it("signs out", async () => {
    await signIn("a@b.co", "x");
    signOut();
    expect(getSession()).toBeNull();
  });

  it("ignores corrupt stored sessions", () => {
    window.localStorage.setItem(SESSION_KEY, "{not json");
    expect(getSession()).toBeNull();
    window.localStorage.setItem(SESSION_KEY, JSON.stringify({ email: "x" }));
    expect(getSession()).toBeNull();
  });

  it("treats unavailable storage as signed out", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    expect(getToken()).toBeNull();
  });
});
