/**
 * Pure CSS/SVG illustration of a Mac desktop: the notch showing a green "done" status,
 * a paragraph with selected text, and the radial menu open at the cursor.
 */
const slices = [
  { label: "Ask", icon: "M12 4a8 8 0 1 0 4.9 14.3L20 20l-1.7-3.1A8 8 0 0 0 12 4Z" },
  { label: "Explain", icon: "M12 3v3M12 18v3M3 12h3M18 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2" },
  { label: "Summarize", icon: "M5 7h14M5 12h10M5 17h7" },
  { label: "Find file", icon: "M4 6h6l2 2h8v10H4Z" },
  { label: "Screen", icon: "M3 5h18v11H3ZM8 20h8M12 16v4" },
  { label: "Rewrite", icon: "M4 20l4-1 11-11-3-3L5 16l-1 4Z" },
];

export function HeroMock() {
  const cx = 150;
  const cy = 150;
  const r = 98;
  return (
    <div
      role="img"
      aria-label="Illustration: Glint's radial menu open at the cursor over selected text, with the Mac notch glowing green to show a finished task."
      className="relative mx-auto aspect-[4/3] w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-gradient-to-br from-accent-soft via-card to-subtle shadow-2xl shadow-accent/10"
    >
      {/* menu bar + notch */}
      <div className="absolute inset-x-0 top-0 flex h-7 items-center justify-between bg-fg/5 px-3 text-[10px] text-muted">
        <span className="font-semibold">Finder</span>
        <span className="hidden sm:inline">Wed 14:02</span>
      </div>
      {/* the Live Island peeking a finished task, in tinted Liquid Glass (@glint/design) */}
      <div className="glint-glass glint-glow--ok absolute left-1/2 top-0 flex h-8 w-44 -translate-x-1/2 items-center gap-2 rounded-b-2xl px-3 text-[10px] sm:w-56">
        <span aria-hidden className="glint-pulse h-2 w-2 shrink-0 rounded-full bg-green-400 shadow-[0_0_10px_2px] shadow-green-400/70" />
        <span className="truncate">Summary ready · 3 bullet points</span>
      </div>

      {/* window with selected text */}
      <div className="absolute left-[6%] top-[18%] w-[58%] rounded-lg border border-line bg-card p-3 shadow-md sm:p-4">
        <div className="mb-2 flex gap-1" aria-hidden>
          <span className="h-2 w-2 rounded-full bg-red-400" />
          <span className="h-2 w-2 rounded-full bg-yellow-400" />
          <span className="h-2 w-2 rounded-full bg-green-400" />
        </div>
        <div className="space-y-1.5" aria-hidden>
          <div className="h-1.5 w-11/12 rounded bg-line" />
          <div className="h-1.5 w-full rounded bg-accent/40" />
          <div className="h-1.5 w-10/12 rounded bg-accent/40" />
          <div className="h-1.5 w-9/12 rounded bg-line" />
          <div className="h-1.5 w-11/12 rounded bg-line" />
          <div className="h-1.5 w-7/12 rounded bg-line" />
        </div>
      </div>

      {/* radial menu */}
      <svg viewBox="0 0 300 300" className="absolute bottom-[-8%] right-[-4%] w-[62%] drop-shadow-xl" aria-hidden>
        <circle cx={cx} cy={cy} r={r + 26} className="fill-card/90 stroke-line" strokeWidth="1" />
        {slices.map((s, i) => {
          const angle = (i / slices.length) * Math.PI * 2 - Math.PI / 2;
          const x = cx + Math.cos(angle) * r * 0.82;
          const y = cy + Math.sin(angle) * r * 0.82;
          const active = i === 2;
          return (
            <g key={s.label} transform={`translate(${x - 22} ${y - 22})`}>
              <rect
                width="44"
                height="44"
                rx="14"
                className={active ? "fill-accent" : "fill-subtle stroke-line"}
                strokeWidth="1"
              />
              <g transform="translate(10 8) scale(1)">
                <path
                  d={s.icon}
                  fill="none"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={active ? "stroke-accent-fg" : "stroke-fg"}
                  transform="scale(1)"
                />
              </g>
              <text x="22" y="58" textAnchor="middle" className="fill-muted text-[9px]">
                {s.label}
              </text>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r="20" className="fill-accent/15" />
        <circle cx={cx} cy={cy} r="7" className="fill-accent" />
        {/* cursor */}
        <path d={`M${cx + 4} ${cy + 4} l0 20 l5 -5 l4 9 l3 -1.5 l-4 -9 l7 0 Z`} className="fill-fg stroke-card" strokeWidth="1.2" />
      </svg>

      {/* Fn + click hint */}
      <div className="absolute bottom-3 left-3 flex items-center gap-1.5 text-[10px] text-muted sm:text-xs">
        <kbd className="rounded border border-line bg-card px-1.5 py-0.5 font-mono shadow-sm">fn</kbd>
        <span>+ click</span>
      </div>
    </div>
  );
}
