import { CustomerFilter, LeadListQuery, LeadStatus, MacRam, type CustomerListQuery } from "@glint/shared";

/** Values accepted for `?since=` on the leads list (from the shared LeadListQuery). */
export const LeadSince = LeadListQuery.shape.since.unwrap();
export type LeadSince = NonNullable<LeadListQuery["since"]>;

export type QueryValue = string | number | boolean | null | undefined;
export type QueryInput = Record<string, QueryValue> | undefined;

/** `?a=1&b=x`, skipping empty values. Returns "" when nothing is set. */
export function buildQuery(input: QueryInput): string {
  if (!input) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

type ParamsLike = { get(name: string): string | null };

export const DEFAULT_PAGE_SIZE = 25;

function readPage(sp: ParamsLike): number {
  const n = Number(sp.get("page"));
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

function readQ(sp: ParamsLike): string | undefined {
  const q = sp.get("q")?.trim();
  return q ? q.slice(0, 200) : undefined;
}

export type LeadFilters = LeadListQuery;

/** Lead list filters from URL search params; invalid values are dropped rather than failing the page. */
export function leadFiltersFromParams(sp: ParamsLike): LeadFilters {
  const status = LeadStatus.safeParse(sp.get("status"));
  const macRam = MacRam.safeParse(sp.get("macRam"));
  const since = LeadSince.safeParse(sp.get("since"));
  return {
    page: readPage(sp),
    pageSize: DEFAULT_PAGE_SIZE,
    q: readQ(sp),
    status: status.success ? status.data : undefined,
    macRam: macRam.success ? macRam.data : undefined,
    since: since.success ? since.data : undefined,
  };
}

export type CustomerFilters = CustomerListQuery;

export function customerFiltersFromParams(sp: ParamsLike): CustomerFilters {
  const filter = CustomerFilter.safeParse(sp.get("filter"));
  return {
    page: readPage(sp),
    pageSize: DEFAULT_PAGE_SIZE,
    q: readQ(sp),
    filter: filter.success ? filter.data : "all",
  };
}

export function pageFromParams(sp: ParamsLike): number {
  return readPage(sp);
}

/**
 * Next URL after changing filters. Changing anything but `page` resets to page 1.
 * Defaults (page 1, filter "all") are omitted to keep URLs clean.
 */
export function withParams(pathname: string, current: ParamsLike & { toString(): string }, patch: Record<string, QueryValue>): string {
  const next = new URLSearchParams(current.toString());
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null || v === "") next.delete(k);
    else next.set(k, String(v));
  }
  if (!("page" in patch)) next.delete("page");
  if (next.get("page") === "1") next.delete("page");
  if (next.get("filter") === "all") next.delete("filter");
  const s = next.toString();
  return s ? `${pathname}?${s}` : pathname;
}

export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}
