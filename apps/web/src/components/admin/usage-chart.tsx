import type { UsageDay } from "@glint/shared";

/** Stacked daily bars (on-device vs BYOK) with failures marked; hand-rolled SVG, no chart lib. */
export function UsageChart({ days }: { days: UsageDay[] }) {
  const sorted = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const total = sorted.reduce((s, d) => s + d.tasks, 0);
  const failures = sorted.reduce((s, d) => s + d.failures, 0);
  const local = sorted.reduce((s, d) => s + d.localTasks, 0);
  const byok = sorted.reduce((s, d) => s + d.byokTasks, 0);

  if (sorted.length === 0 || total === 0) {
    return <p className="py-6 text-center text-sm text-muted">No tasks in the last 30 days.</p>;
  }

  const max = Math.max(1, ...sorted.map((d) => Math.max(d.tasks, d.localTasks + d.byokTasks)));
  const W = 600;
  const H = 120;
  const gap = 2;
  const bw = W / sorted.length - gap;

  return (
    <div>
      <dl className="mb-3 grid grid-cols-4 gap-2 text-sm">
        {[
          ["Tasks", total],
          ["On-device", local],
          ["BYOK", byok],
          ["Failures", failures],
        ].map(([k, v]) => (
          <div key={k as string}>
            <dt className="text-xs text-muted">{k}</dt>
            <dd className="font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <svg
        viewBox={`0 0 ${W} ${H + 16}`}
        className="h-36 w-full"
        role="img"
        aria-label={`Daily tasks for the last ${sorted.length} days: ${total} total, ${failures} failed.`}
        preserveAspectRatio="none"
      >
        <line x1="0" x2={W} y1={H} y2={H} className="stroke-line" strokeWidth="1" />
        {sorted.map((d, i) => {
          const x = i * (bw + gap);
          const hLocal = (d.localTasks / max) * H;
          const hByok = (d.byokTasks / max) * H;
          const hFail = (Math.min(d.failures, d.tasks) / max) * H;
          return (
            <g key={d.date}>
              <title>{`${d.date}: ${d.tasks} tasks (${d.localTasks} local, ${d.byokTasks} BYOK), ${d.failures} failed`}</title>
              <rect x={x} y={H - hLocal} width={bw} height={hLocal} className="fill-accent" />
              <rect x={x} y={H - hLocal - hByok} width={bw} height={hByok} className="fill-muted/50" />
              {d.failures > 0 && <rect x={x} y={H - hFail} width={bw} height={Math.max(1.5, hFail)} className="fill-bad/70" />}
            </g>
          );
        })}
        <text x="0" y={H + 13} className="fill-muted text-[10px]">
          {sorted[0].date}
        </text>
        <text x={W} y={H + 13} textAnchor="end" className="fill-muted text-[10px]">
          {sorted[sorted.length - 1].date}
        </text>
      </svg>
      <div className="mt-1 flex gap-4 text-xs text-muted">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-2 w-2 rounded-sm bg-accent" /> On-device
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-2 w-2 rounded-sm bg-muted/50" /> BYOK
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-2 w-2 rounded-sm bg-bad/70" /> Failures
        </span>
      </div>
    </div>
  );
}
