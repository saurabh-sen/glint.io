"use client";

import type { DashboardStats } from "@glint/shared";
import Link from "next/link";
import { DailyCharts } from "@/components/admin/daily-charts";
import { PageHeader } from "@/components/admin/shell";
import { Button, Card, ErrorState, LoadingState } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { formatMoney, formatNumber, formatPercent } from "@/lib/format";
import { useApi } from "@/lib/use-api";

export interface StatCard {
  label: string;
  value: string;
  hint?: string;
  href?: string;
  tone?: "default" | "warn" | "bad";
}

/** Maps DashboardStats to cards; each links to the list filter that best matches it. */
export function statCards(s: DashboardStats): StatCard[] {
  return [
    { label: "Leads today", value: formatNumber(s.leadsToday), hint: `${formatNumber(s.leadsTotal)} total`, href: "/admin/leads?since=today" },
    { label: "Leads this week", value: formatNumber(s.leadsThisWeek), hint: "last 7 days", href: "/admin/leads?since=week" },
    { label: "Confirmed", value: formatPercent(s.confirmedRate), hint: "of all leads", href: "/admin/leads?status=confirmed" },
    { label: "Invited", value: formatNumber(s.invited), href: "/admin/leads?status=invited" },
    { label: "Installed", value: formatNumber(s.installed), hint: "with a device", href: "/admin/customers" },
    { label: "Active trials", value: formatNumber(s.activeTrials), href: "/admin/customers?filter=trialing" },
    {
      label: "Trials ending in 48h",
      value: formatNumber(s.trialsEndingIn48h),
      href: "/admin/customers?filter=ending_soon",
      tone: s.trialsEndingIn48h > 0 ? "warn" : "default",
    },
    { label: "Paid users", value: formatNumber(s.paidUsers), href: "/admin/customers?filter=paid" },
    { label: "MRR", value: formatMoney(s.mrrMinor, s.currency), hint: s.currency, href: "/admin/customers?filter=paid" },
    { label: "Trial → paid", value: formatPercent(s.trialToPaidRate), href: "/admin/customers?filter=paid" },
    {
      label: "Tasks today",
      value: formatNumber(s.tasksToday),
      hint: `${formatNumber(s.localTasksToday)} local · ${formatNumber(s.byokTasksToday)} BYOK`,
      href: "/admin/customers",
    },
    {
      label: "Failure rate today",
      value: formatPercent(s.failureRateToday),
      tone: s.failureRateToday >= 0.1 ? "bad" : s.failureRateToday >= 0.05 ? "warn" : "default",
    },
  ];
}

function StatTile({ card }: { card: StatCard }) {
  const valueCls = card.tone === "bad" ? "text-bad" : card.tone === "warn" ? "text-warn" : "text-fg";
  const body = (
    <>
      <p className="text-xs font-medium text-muted">{card.label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${valueCls}`}>{card.value}</p>
      {card.hint && <p className="mt-0.5 text-xs text-muted">{card.hint}</p>}
    </>
  );
  const cls = "block rounded-lg border border-line bg-card p-4";
  return card.href ? (
    <Link href={card.href} className={`${cls} transition-colors hover:border-accent/60`}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

/** Horizontal split bar of today's tasks by runtime. */
export function RuntimeSplit({ local, byok }: { local: number; byok: number }) {
  const total = local + byok;
  const localPct = total ? (local / total) * 100 : 0;
  return (
    <div>
      <div
        className="flex h-3 w-full overflow-hidden rounded-full bg-subtle"
        role="img"
        aria-label={`${local} local tasks and ${byok} BYOK tasks today`}
      >
        <div className="h-full bg-accent" style={{ width: `${localPct}%` }} />
        <div className="h-full bg-muted/50" style={{ width: `${total ? 100 - localPct : 0}%` }} />
      </div>
      <div className="mt-2 flex justify-between text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-accent" aria-hidden /> On-device {formatNumber(local)}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full bg-muted/50" aria-hidden /> BYOK {formatNumber(byok)}
        </span>
      </div>
    </div>
  );
}

export function DashboardView() {
  const { data, error, loading, reload } = useApi("stats", () => api.stats());

  return (
    <>
      <PageHeader
        title="Dashboard"
        description="Beta funnel, trials and usage at a glance."
        actions={
          <Button onClick={reload} disabled={loading}>
            Refresh
          </Button>
        }
      />
      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <LoadingState label="Loading stats" />
      ) : (
        <div className="space-y-4">
          {error && <ErrorState error={error} onRetry={reload} />}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
            {statCards(data).map((c) => (
              <StatTile key={c.label} card={c} />
            ))}
          </div>
          <Card title="Last 30 days">
            <DailyCharts daily={data.daily} />
          </Card>
          <Card title="Tasks today by runtime">
            <RuntimeSplit local={data.localTasksToday} byok={data.byokTasksToday} />
          </Card>
        </div>
      )}
    </>
  );
}
