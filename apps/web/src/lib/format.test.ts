import { describe, expect, it } from "vitest";
import { formatMoney, formatPercent, formatRelative, toCsv } from "./format";

describe("format", () => {
  it("formats money from minor units per currency", () => {
    expect(formatMoney(248000, "USD")).toBe("$2,480.00");
    expect(formatMoney(1500, "JPY")).toBe("¥1,500");
    expect(formatMoney(99900, "INR")).toContain("999");
  });

  it("formats percentages", () => {
    expect(formatPercent(0.62)).toBe("62%");
    expect(formatPercent(0.034)).toBe("3.4%");
    expect(formatPercent(0)).toBe("0%");
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-11-07T12:00:00Z");
    expect(formatRelative(null, now)).toBe("never");
    expect(formatRelative("2026-11-07T10:00:00Z", now)).toBe("2h ago");
    expect(formatRelative("2026-11-04T12:00:00Z", now)).toBe("3d ago");
  });

  it("escapes CSV values", () => {
    const csv = toCsv([{ a: 'x,"y"', b: null }], [
      { header: "a", value: (r) => r.a },
      { header: "b", value: (r) => r.b },
    ]);
    expect(csv).toBe('a,b\r\n"x,""y""",\r\n');
  });
});
