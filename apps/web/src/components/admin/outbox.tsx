"use client";

import { PageHeader } from "@/components/admin/shell";
import { Button, EmptyState, ErrorState, LoadingState } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useApi } from "@/lib/use-api";

/** Dev-only list of emails captured by the placeholder mailer, newest first. */
export function OutboxView() {
  const { data, error, loading, reload } = useApi("outbox", () => api.outbox());
  const emails = [...(data?.emails ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return (
    <>
      <PageHeader
        title="Dev outbox"
        description="Emails sent by the placeholder mailer. Follow the links to test confirm and download flows."
        actions={
          <Button onClick={reload} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </Button>
        }
      />
      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <LoadingState label="Loading outbox" />
      ) : emails.length === 0 ? (
        <div className="rounded-lg border border-line bg-card">
          <EmptyState title="No emails yet">Join the waitlist from the landing page to generate one.</EmptyState>
        </div>
      ) : (
        <ul className="space-y-2">
          {emails.map((m) => (
            <li key={m.id} className="rounded-lg border border-line bg-card p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-sm font-medium">{m.subject}</p>
                <span className="text-xs text-muted">{formatDateTime(m.createdAt)}</span>
              </div>
              <p className="text-xs text-muted">
                To <span className="text-fg">{m.to}</span> · template <code className="font-mono">{m.template}</code>
              </p>
              {m.links.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {m.links.map((href) => (
                    <li key={href} className="truncate">
                      <a href={href} target="_blank" rel="noreferrer" className="font-mono text-xs text-accent hover:underline">
                        {href}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
