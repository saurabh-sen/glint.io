"use client";

import type { DailyPoint } from "@glint/shared";
import { useState } from "react";
import { formatNumber } from "@/lib/format";

/**
 * 30-day dashboard series as two small-multiple bar charts sharing the same x axis:
 * leads (one series) and tasks (stacked on-device + BYOK). Leads and tasks have different
 * scales, so they never share a y axis. Hand-rolled SVG; hover shows a per-day tooltip,
 * and a table view is available for screen readers and exact values.
 */
const W = 600;
const H = 110;
const GAP = 2;

function shortDate(iso: string) {
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** Smallest "round" value >= n, so bars use most of the plot height (e.g. 1024 -> 1200). */
export function niceMax(n: number) {
  if (n <= 4) return Math.max(1, n);
  const pow = 10 ** Math.floor(Math.log10(n));
  const step = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => s * pow >= n) ?? 10;
  return step * pow;
}

type Series = { key: "leads" | "localTasks" | "byokTasks"; label: string; cls: string; swatch: string };

const leadSeries: Series[] = [{ key: "leads", label: "Leads", cls: "fill-accent", swatch: "bg-accent" }];
const taskSeries: Series[] = [
  { key: "localTasks", label: "On-device", cls: "fill-accent", swatch: "bg-accent" },
  { key: "byokTasks", label: "BYOK", cls: "fill-muted/60", swatch: "bg-muted/60" },
];

function BarChart({
  title,
  days,
  series,
  hover,
  onHover,
}: {
  title: string;
  days: DailyPoint[];
  series: Series[];
  hover: number | null;
  onHover: (i: number | null) => void;
}) {
  const totals = days.map((d) => series.reduce((s, x) => s + d[x.key], 0));
  const max = niceMax(Math.max(0, ...totals));
  const slot = W / days.length;
  const bw = Math.max(1, slot - GAP);
  const sum = totals.reduce((a, b) => a + b, 0);
  const hovered = hover !== null ? days[hover] : null;

  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">
          {title} <span className="font-normal text-muted">· {formatNumber(sum)} in 30 days</span>
        </span>
        {series.length > 1 && (
          <span className="flex gap-3 text-xs text-muted">
            {series.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span aria-hidden className={`h-2 w-2 rounded-sm ${s.swatch}`} /> {s.label}
              </span>
            ))}
          </span>
        )}
      </figcaption>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H + 16}`}
          preserveAspectRatio="none"
          className="h-32 w-full overflow-visible"
          aria-hidden
          onMouseLeave={() => onHover(null)}
        >
          <line x1="0" x2={W} y1={0} y2={0} className="stroke-line" strokeDasharray="2 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          <line x1="0" x2={W} y1={H / 2} y2={H / 2} className="stroke-line" strokeDasharray="2 4" strokeWidth="1" vectorEffect="non-scaling-stroke" />
          {days.map((d, i) => {
            let y = H;
            const x = i * slot + GAP / 2;
            return (
              <g key={d.date} opacity={hover === null || hover === i ? 1 : 0.45}>
                {series.map((s, si) => {
                  const h = (d[s.key] / max) * H;
                  if (h <= 0) return null;
                  // 2px surface gap between stacked segments
                  const gap = si > 0 ? Math.min(GAP, h / 2) : 0;
                  y -= h;
                  return <rect key={s.key} x={x} y={y + gap} width={bw} height={Math.max(0.5, h - gap)} rx="1.5" className={s.cls} />;
                })}
                {/* hit target spans the full slot height */}
                <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => onHover(i)} />
              </g>
            );
          })}
          <line x1="0" x2={W} y1={H} y2={H} className="stroke-line" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="pointer-events-none absolute right-0 top-0 -translate-y-1/2 bg-card pl-1 text-[10px] tabular-nums text-muted">{formatNumber(max)}</div>
        <div className="mt-0.5 flex justify-between text-[10px] text-muted">
          <span>{shortDate(days[0].date)}</span>
          <span>{shortDate(days[days.length - 1].date)}</span>
        </div>
        {hovered && hover !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-2 z-10 rounded-md border border-line bg-card px-2 py-1 text-xs shadow-md"
            style={{
              left: `${((hover + 0.5) / days.length) * 100}%`,
              transform: hover > days.length / 2 ? "translateX(calc(-100% - 8px))" : "translateX(8px)",
            }}
          >
            <p className="font-medium">{shortDate(hovered.date)}</p>
            {series.map((s) => (
              <p key={s.key} className="flex items-center gap-1.5 whitespace-nowrap text-muted">
                <span aria-hidden className={`h-2 w-2 rounded-sm ${s.swatch}`} />
                {s.label} <span className="ml-auto pl-2 tabular-nums text-fg">{formatNumber(hovered[s.key])}</span>
              </p>
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}

export function DailyCharts({ daily }: { daily: DailyPoint[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const days = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  if (days.length === 0) return <p className="py-6 text-center text-sm text-muted">No activity in the last 30 days.</p>;

  return (
    <div>
      <div className="grid gap-6 lg:grid-cols-2">
        <BarChart title="Leads per day" days={days} series={leadSeries} hover={hover} onHover={setHover} />
        <BarChart title="Tasks per day" days={days} series={taskSeries} hover={hover} onHover={setHover} />
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-xs text-muted">Show as table</summary>
        <div className="mt-2 max-h-64 overflow-auto">
          <table className="w-full text-xs tabular-nums">
            <caption className="sr-only">Daily leads and tasks for the last {days.length} days</caption>
            <thead className="text-muted">
              <tr>
                <th className="py-1 text-left font-medium">Date</th>
                <th className="py-1 text-right font-medium">Leads</th>
                <th className="py-1 text-right font-medium">Tasks</th>
                <th className="py-1 text-right font-medium">On-device</th>
                <th className="py-1 text-right font-medium">BYOK</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {days.map((d) => (
                <tr key={d.date}>
                  <td className="py-1">{d.date}</td>
                  <td className="py-1 text-right">{d.leads}</td>
                  <td className="py-1 text-right">{d.tasks}</td>
                  <td className="py-1 text-right">{d.localTasks}</td>
                  <td className="py-1 text-right">{d.byokTasks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
