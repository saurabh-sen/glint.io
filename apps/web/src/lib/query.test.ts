import { describe, expect, it } from "vitest";
import { buildQuery, customerFiltersFromParams, leadFiltersFromParams, pageCount, withParams } from "./query";

const sp = (s: string) => new URLSearchParams(s);

describe("query building", () => {
  it("buildQuery skips empty values", () => {
    expect(buildQuery({ a: 1, b: "", c: undefined, d: null, e: "x y" })).toBe("?a=1&e=x+y");
    expect(buildQuery({})).toBe("");
    expect(buildQuery(undefined)).toBe("");
  });

  it("reads lead filters and drops invalid values", () => {
    expect(leadFiltersFromParams(sp("page=3&q=%20ada%20&status=confirmed&macRam=32%2B"))).toEqual({
      page: 3,
      pageSize: 25,
      q: "ada",
      status: "confirmed",
      macRam: "32+",
    });
    expect(leadFiltersFromParams(sp("page=-1&status=bogus&macRam=4"))).toEqual({
      page: 1,
      pageSize: 25,
      q: undefined,
      status: undefined,
      macRam: undefined,
    });
  });

  it("reads ?since= for leads and drops unknown values", () => {
    expect(leadFiltersFromParams(sp("since=today")).since).toBe("today");
    expect(leadFiltersFromParams(sp("since=week")).since).toBe("week");
    expect(leadFiltersFromParams(sp("since=month")).since).toBeUndefined();
    expect(buildQuery(leadFiltersFromParams(sp("since=week&page=2")))).toBe("?page=2&pageSize=25&since=week");
  });

  it("reads customer filters with 'all' as default", () => {
    expect(customerFiltersFromParams(sp("filter=ending_soon&page=2")).filter).toBe("ending_soon");
    expect(customerFiltersFromParams(sp("filter=nope")).filter).toBe("all");
  });

  it("withParams resets the page when filters change and omits defaults", () => {
    expect(withParams("/admin/leads", sp("page=4&status=pending"), { status: "invited" })).toBe("/admin/leads?status=invited");
    expect(withParams("/admin/leads", sp("status=pending"), { page: 2 })).toBe("/admin/leads?status=pending&page=2");
    expect(withParams("/admin/leads", sp("page=2"), { page: 1 })).toBe("/admin/leads");
    expect(withParams("/admin/customers", sp("filter=paid"), { filter: "all" })).toBe("/admin/customers");
    expect(withParams("/admin/leads", sp("q=x"), { q: "" })).toBe("/admin/leads");
  });

  it("pageCount is at least 1", () => {
    expect(pageCount(0, 25)).toBe(1);
    expect(pageCount(51, 25)).toBe(3);
  });
});
