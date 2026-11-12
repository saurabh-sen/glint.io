"use client";

import { LeadStatus, MacRam, type Lead } from "@glint/shared";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { SearchBox } from "@/components/admin/search-box";
import { PageHeader } from "@/components/admin/shell";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  LoadingState,
  Notice,
  Pagination,
  fieldBase,
  inlineInputCls,
  tdCls,
  thCls,
} from "@/components/ui/primitives";
import { api, errorMessage } from "@/lib/api";
import { downloadFile, formatDate, toCsv } from "@/lib/format";
import { buildQuery, leadFiltersFromParams, withParams, type LeadSince } from "@/lib/query";
import { useApi } from "@/lib/use-api";

export const leadCsvColumns: { header: string; value: (l: Lead) => unknown }[] = [
  { header: "id", value: (l) => l.id },
  { header: "email", value: (l) => l.email },
  { header: "name", value: (l) => l.name },
  { header: "status", value: (l) => l.status },
  { header: "mac_chip", value: (l) => l.macChip },
  { header: "mac_ram", value: (l) => l.macRam },
  { header: "use_case", value: (l) => l.useCase },
  { header: "utm_source", value: (l) => l.utmSource },
  { header: "utm_campaign", value: (l) => l.utmCampaign },
  { header: "invite_code", value: (l) => l.inviteCode },
  { header: "invited_at", value: (l) => l.invitedAt },
  { header: "created_at", value: (l) => l.createdAt },
];

export const sinceLabels: Record<LeadSince, string> = {
  today: "Signed up today",
  week: "Signed up in the last 7 days",
};

type Pending =
  | { kind: "invite_selected"; ids: string[] }
  | { kind: "invite_next"; count: number }
  | { kind: "resend"; ids: string[] };

export function LeadsView() {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const filters = leadFiltersFromParams(sp);
  const key = `leads${buildQuery(filters)}`;
  const { data, error, loading, reload } = useApi(key, () => api.leads(filters));

  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>({ key, ids: new Set() });
  const selected = selection.key === key ? selection.ids : new Set<string>();
  const [nextCountRaw, setNextCountRaw] = useState("10");
  const nextCount = Math.min(100, Math.max(1, Math.floor(Number(nextCountRaw)) || 1));
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const go = (patch: Record<string, string | number | undefined>) => router.replace(withParams(pathname, sp, patch));

  const items = data?.items ?? [];
  const allChecked = items.length > 0 && items.every((l) => selected.has(l.id));
  const toggle = (id: string) => {
    const ids = new Set(selected);
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
    setSelection({ key, ids });
  };
  const toggleAll = () => setSelection({ key, ids: allChecked ? new Set() : new Set(items.map((l) => l.id)) });

  const selectedLeads = items.filter((l) => selected.has(l.id));
  const resendable = selectedLeads.filter((l) => l.status === "pending");

  async function runPending() {
    if (!pending) return;
    setBusy(true);
    setNotice(null);
    try {
      if (pending.kind === "invite_selected") {
        const res = await api.invite({ leadIds: pending.ids });
        setNotice({ tone: "ok", text: `Invited ${res.invited.length} lead${res.invited.length === 1 ? "" : "s"}.` });
      } else if (pending.kind === "invite_next") {
        const res = await api.invite({ count: pending.count });
        setNotice({
          tone: "ok",
          text: res.invited.length ? `Invited the next ${res.invited.length} confirmed lead${res.invited.length === 1 ? "" : "s"}.` : "No confirmed leads waiting for an invite.",
        });
      } else {
        const results = await Promise.allSettled(pending.ids.map((id) => api.resendConfirmation(id)));
        const failed = results.filter((r) => r.status === "rejected");
        setNotice(
          failed.length
            ? { tone: "bad", text: `Resent ${results.length - failed.length}, ${failed.length} failed: ${errorMessage((failed[0] as PromiseRejectedResult).reason)}` }
            : { tone: "ok", text: `Resent confirmation to ${results.length} lead${results.length === 1 ? "" : "s"}.` },
        );
      }
      setSelection({ key, ids: new Set() });
      reload();
    } catch (err) {
      setNotice({ tone: "bad", text: errorMessage(err) });
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  function exportCsv() {
    downloadFile(`glint-leads-page-${filters.page}.csv`, toCsv(items, leadCsvColumns), "text/csv;charset=utf-8");
  }

  const dialog = (() => {
    if (!pending) return null;
    if (pending.kind === "invite_selected")
      return { title: `Invite ${pending.ids.length} selected lead${pending.ids.length === 1 ? "" : "s"}?`, body: "Each lead gets an invite email with a personal download link.", label: "Send invites" };
    if (pending.kind === "invite_next")
      return { title: `Invite the next ${pending.count} confirmed leads?`, body: "Oldest confirmed leads are invited first. Each gets an invite email with a download link.", label: "Send invites" };
    return { title: `Resend confirmation to ${pending.ids.length} lead${pending.ids.length === 1 ? "" : "s"}?`, body: "Only leads that haven't confirmed yet are included.", label: "Resend" };
  })();

  return (
    <>
      <PageHeader
        title="Leads"
        description={data ? `${data.total} lead${data.total === 1 ? "" : "s"} match` : "Waitlist sign-ups"}
        actions={
          <>
            <label className="flex items-center gap-1.5 whitespace-nowrap text-sm text-muted">
              Invite next
              <input
                type="number"
                min={1}
                max={100}
                value={nextCountRaw}
                onChange={(e) => setNextCountRaw(e.target.value)}
                className={`w-16 ${fieldBase}`}
                aria-label="Number of confirmed leads to invite"
              />
            </label>
            <Button variant="primary" onClick={() => setPending({ kind: "invite_next", count: nextCount })}>
              Invite next {nextCount}
            </Button>
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox key={filters.q ?? ""} initial={filters.q ?? ""} placeholder="Search email, name, use case" onSearch={(q) => go({ q })} />
        <label className="sr-only" htmlFor="lead-status">
          Status
        </label>
        <select id="lead-status" className={inlineInputCls} value={filters.status ?? ""} onChange={(e) => go({ status: e.target.value })}>
          <option value="">All statuses</option>
          {LeadStatus.options.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <label className="sr-only" htmlFor="lead-ram">
          RAM
        </label>
        <select id="lead-ram" className={inlineInputCls} value={filters.macRam ?? ""} onChange={(e) => go({ macRam: e.target.value })}>
          <option value="">Any RAM</option>
          {MacRam.options.map((r) => (
            <option key={r} value={r}>
              {r === "unknown" ? "Unknown RAM" : `${r} GB`}
            </option>
          ))}
        </select>
      </div>

      {filters.since && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">Filtered:</span>
          <span className="inline-flex items-center gap-1 rounded-full border border-accent/40 bg-accent-soft py-0.5 pl-2.5 pr-1 text-xs font-medium text-accent">
            {sinceLabels[filters.since]}
            <button
              type="button"
              aria-label={`Remove filter: ${sinceLabels[filters.since]}`}
              className="rounded-full px-1.5 leading-5 hover:bg-accent/15"
              onClick={() => go({ since: undefined })}
            >
              ×
            </button>
          </span>
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted">{selected.size} selected</span>
        <Button disabled={selected.size === 0} onClick={() => setPending({ kind: "invite_selected", ids: [...selected] })}>
          Invite selected
        </Button>
        <Button
          disabled={resendable.length === 0}
          title="Only pending (unconfirmed) leads"
          onClick={() => setPending({ kind: "resend", ids: resendable.map((l) => l.id) })}
        >
          Resend confirmation{resendable.length ? ` (${resendable.length})` : ""}
        </Button>
        <Button disabled={items.length === 0} onClick={exportCsv}>
          Export CSV (this page)
        </Button>
        {loading && data && <span className="text-xs text-muted">Updating…</span>}
      </div>

      {notice && (
        <div className="mb-3">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-line bg-card">
        {error && !data ? (
          <div className="p-4">
            <ErrorState error={error} onRetry={reload} />
          </div>
        ) : !data ? (
          <LoadingState label="Loading leads" />
        ) : items.length === 0 ? (
          <EmptyState title="No leads found">Try a different search or filter.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="border-b border-line bg-subtle/60">
                <tr>
                  <th className={`${thCls} w-8`}>
                    <input type="checkbox" aria-label="Select all on this page" checked={allChecked} onChange={toggleAll} />
                  </th>
                  <th className={thCls}>Email</th>
                  <th className={thCls}>Name</th>
                  <th className={thCls}>Status</th>
                  <th className={thCls}>Chip</th>
                  <th className={thCls}>RAM</th>
                  <th className={thCls}>Use case</th>
                  <th className={thCls}>Source</th>
                  <th className={thCls}>Signed up</th>
                  <th className={thCls}>Invited</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {items.map((l) => (
                  <tr key={l.id} className={selected.has(l.id) ? "bg-accent-soft/40" : "hover:bg-subtle/50"}>
                    <td className={tdCls}>
                      <input type="checkbox" aria-label={`Select ${l.email}`} checked={selected.has(l.id)} onChange={() => toggle(l.id)} />
                    </td>
                    <td className={`${tdCls} font-medium`}>{l.email}</td>
                    <td className={tdCls}>{l.name ?? "–"}</td>
                    <td className={tdCls}>
                      <Badge value={l.status} />
                    </td>
                    <td className={tdCls}>{l.macChip ?? "–"}</td>
                    <td className={tdCls}>{l.macRam ?? "–"}</td>
                    <td className={`${tdCls} max-w-64 truncate`} title={l.useCase ?? undefined}>
                      {l.useCase ?? "–"}
                    </td>
                    <td className={`${tdCls} text-muted`}>{[l.utmSource, l.utmCampaign].filter(Boolean).join(" / ") || "–"}</td>
                    <td className={`${tdCls} text-muted`}>{formatDate(l.createdAt)}</td>
                    <td className={`${tdCls} text-muted`}>{formatDate(l.invitedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {data && data.total > 0 && <Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => go({ page })} />}

      <ConfirmDialog
        open={pending !== null}
        title={dialog?.title ?? ""}
        confirmLabel={dialog?.label}
        busy={busy}
        onConfirm={runPending}
        onCancel={() => !busy && setPending(null)}
      >
        <p>{dialog?.body}</p>
      </ConfirmDialog>
    </>
  );
}
