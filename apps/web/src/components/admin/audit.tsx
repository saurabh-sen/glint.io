"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/admin/shell";
import { Button, EmptyState, ErrorState, LoadingState, Pagination, tdCls, thCls } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { formatDateTime, humanize } from "@/lib/format";
import { DEFAULT_PAGE_SIZE, pageFromParams, withParams } from "@/lib/query";
import { useApi } from "@/lib/use-api";

export function AuditView() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const page = pageFromParams(sp);
  const { data, error, loading, reload } = useApi(`audit:${page}`, () => api.audit({ page, pageSize: DEFAULT_PAGE_SIZE }));
  const items = data?.items ?? [];

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every admin action, newest first."
        actions={
          <Button onClick={reload} disabled={loading}>
            Refresh
          </Button>
        }
      />
      <div className="overflow-hidden rounded-lg border border-line bg-card">
        {error && !data ? (
          <div className="p-4">
            <ErrorState error={error} onRetry={reload} />
          </div>
        ) : !data ? (
          <LoadingState label="Loading audit log" />
        ) : items.length === 0 ? (
          <EmptyState title="No admin actions yet" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-line bg-subtle/60">
                <tr>
                  <th className={thCls}>When</th>
                  <th className={thCls}>Admin</th>
                  <th className={thCls}>Action</th>
                  <th className={thCls}>Target</th>
                  <th className={thCls}>Reason</th>
                  <th className={thCls}>Payload</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line align-top">
                {items.map((a) => (
                  <tr key={a.id}>
                    <td className={`${tdCls} text-muted`}>{formatDateTime(a.createdAt)}</td>
                    <td className={`${tdCls} font-mono text-xs`}>{a.adminId}</td>
                    <td className={`${tdCls} font-medium`}>{humanize(a.action)}</td>
                    <td className={tdCls}>
                      {a.targetUser ? (
                        <Link href={`/admin/customers/${encodeURIComponent(a.targetUser)}`} className="font-mono text-xs text-accent hover:underline">
                          {a.targetUser}
                        </Link>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className={`${tdCls} max-w-72 whitespace-normal text-muted`}>{a.reason ?? "–"}</td>
                    <td className={tdCls}>
                      {Object.keys(a.payload).length ? (
                        <details>
                          <summary className="cursor-pointer text-xs text-muted">View</summary>
                          <pre className="mt-1 max-h-48 max-w-md overflow-auto rounded bg-subtle p-2 font-mono text-xs">{JSON.stringify(a.payload, null, 2)}</pre>
                        </details>
                      ) : (
                        "–"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && data.total > 0 && (
        <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={(p) => router.replace(withParams(pathname, sp, { page: p }))} />
      )}
    </>
  );
}
