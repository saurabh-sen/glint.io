/** Glint design tokens for code (canvas, native bridges, inline styles). Mirrors tokens.css; keep in step. */
export const color = {
  cyan: "#24c8db",
  cyanStrong: "#12b4c8",
  cyanInk: "#0b7f8c",
  yellow: "#ffc131",
  yellowLight: "#ffd97a",
  yellowInk: "#8a5d00",
  onCyan: "#03181b",
  ok: "#34d399",
  warn: "#ffc131",
  bad: "#ff5f57",
  ink: { 0: "#000000", 1: "#0b1012", 2: "#11181a", 3: "#1a2326", line: "#1f2a2d", text: "#eef4f5", muted: "#8fa2a6" },
  paper: { 0: "#ffffff", 1: "#f4f6f7", 2: "#e9eef0", line: "#d9e1e3", text: "#0d1517", muted: "#5a6a6e" },
} as const;

export const radius = { xs: 6, sm: 8, md: 12, lg: 18, island: 24, notch: 10, pill: 999 } as const;
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32, 12: 48 } as const;

/** One spring for size changes. Durations in seconds (CSS and native animations share them). */
export const motion = {
  spring: [0.32, 0.72, 0, 1] as const,
  open: 0.42,
  close: 0.34,
  fade: 0.24,
} as const;

/** Liquid Glass: untinted (native NSGlassEffectView, Regular style) with a dimming layer behind text. */
export const glass = {
  dim: "rgba(0, 0, 0, 0.3)",
  blurPx: 16,
  saturate: 1.85,
} as const;
