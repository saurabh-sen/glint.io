"use client";

import { CustomerFilter } from "@glint/shared";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { SearchBox } from "@/components/admin/search-box";
import { PageHeader } from "@/components/admin/shell";
import { Badge, EmptyState, ErrorState, LoadingState, Pagination, tdCls, thCls } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { formatDate, formatRelative } from "@/lib/format";
import { buildQuery, customerFiltersFromParams, withParams } from "@/lib/query";
import { useApi } from "@/lib/use-api";

export const filterLabels: Record<CustomerFilter, string> = {
  all: "All",
  trialing: "Trialing",
  ending_soon: "Ending soon",
  expired: "Expired",
  paid: "Paid",
  cancelled: "Cancelled",
  byok: "BYOK",
  inactive_7d: "Inactive 7d",
  suspended: "Suspended",
};

export function CustomersView() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const filters = customerFiltersFromParams(sp);
  const key = `customers${buildQuery(filters)}`;
  const { data, error, loading, reload } = useApi(key, () => api.customers(filters));
  const [now] = useState(() => Date.now());
  const go = (patch: Record<string, string | number | undefined>) => router.replace(withParams(pathname, sp, patch));
  const items = data?.items ?? [];

  return (
    <>
      <PageHeader title="Customers" description={data ? `${data.total} customer${data.total === 1 ? "" : "s"} match` : "Signed-up users"} />

      <div role="tablist" aria-label="Customer filter" className="mb-3 flex gap-1 overflow-x-auto border-b border-line">
        {CustomerFilter.options.map((f) => {
          const active = filters.filter === f;
          return (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => go({ filter: f })}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
                active ? "border-accent font-medium text-accent" : "border-transparent text-muted hover:text-fg"
              }`}
            >
              {filterLabels[f]}
            </button>
          );
        })}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox key={filters.q ?? ""} initial={filters.q ?? ""} placeholder="Search email or user id" onSearch={(q) => go({ q })} />
        {loading && data && <span className="text-xs text-muted">Updating…</span>}
      </div>

      <div className="overflow-hidden rounded-lg border border-line bg-card">
        {error && !data ? (
          <div className="p-4">
            <ErrorState error={error} onRetry={reload} />
          </div>
        ) : !data ? (
          <LoadingState label="Loading customers" />
        ) : items.length === 0 ? (
          <EmptyState title="No customers found">Try another filter or search.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-line bg-subtle/60">
                <tr>
                  <th className={thCls}>Email</th>
                  <th className={thCls}>Plan</th>
                  <th className={thCls}>Licence</th>
                  <th className={thCls}>Trial left</th>
                  <th className={thCls}>Subscription</th>
                  <th className={`${thCls} text-right`}>Devices</th>
                  <th className={thCls}>Last seen</th>
                  <th className={thCls}>App</th>
                  <th className={`${thCls} text-right`}>Tasks 7d</th>
                  <th className={thCls}>Joined</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.map((c) => (
                  <tr key={c.userId} className="hover:bg-subtle/50">
                    <td className={tdCls}>
                      <Link href={`/admin/customers/${encodeURIComponent(c.userId)}`} className="font-medium text-accent hover:underline">
                        {c.email}
                      </Link>
                      {c.status !== "active" && (
                        <span className="ml-2">
                          <Badge value={c.status} />
                        </span>
                      )}
                    </td>
                    <td className={tdCls}>
                      <Badge value={c.plan} />
                    </td>
                    <td className={tdCls}>
                      <Badge value={c.licenceStatus} />
                    </td>
                    <td className={`${tdCls} tabular-nums ${c.trialDaysLeft !== null && c.trialDaysLeft <= 2 ? "text-warn" : ""}`}>
                      {c.trialDaysLeft === null ? "–" : `${c.trialDaysLeft}d`}
                    </td>
                    <td className={tdCls}>{c.subscriptionStatus ? <Badge value={c.subscriptionStatus} /> : "–"}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{c.deviceCount}</td>
                    <td className={`${tdCls} text-muted`} title={c.lastSeenAt ?? undefined}>
                      {formatRelative(c.lastSeenAt, now)}
                    </td>
                    <td className={`${tdCls} font-mono text-xs`}>{c.appVersion ?? "–"}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{c.tasks7d}</td>
                    <td className={`${tdCls} text-muted`}>{formatDate(c.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && data.total > 0 && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => go({ page })} />}
    </>
  );
}
