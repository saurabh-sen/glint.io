/**
 * Radial menu geometry (window points, origin top-left of the 280 pt radial window).
 * Sizes follow macOS: 44 pt round buttons like Control Center's, 18 pt icons like SF Symbols in them, a 24 pt
 * control-size label pill. Everything sits on one Liquid Glass disc; the features are wells in it. The circle is
 * split into one equal sector per feature (360 / n); hovering anywhere in a sector selects it.
 */
export const RADIAL = {
  canvas: 280,
  ring: 66,
  bubble: 44,
  active: 52,
  icon: 18,
  /** size while bursting out of the centre */
  start: 12,
  hubH: 24,
  /** no sector this close to the centre (the label pill) */
  deadZone: 16,
  /** the sector arc's radius (just outside the bubbles) */
  arc: 98,
  /** the glass disc everything sits on */
  disc: 224,
} as const;

/** Overshooting curve for the bouncy feel (y > 1), and its durations in seconds. */
export const BOUNCE: [number, number, number, number] = [0.34, 1.56, 0.64, 1];
export const OPEN_S = 0.52;
export const HOVER_S = 0.38;

export interface Shape {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

export type Phase = "start" | "open";

/** Offset of bubble i from the centre; angles in degrees, 0 = top, clockwise. */
export function bubbleOffset(angleDeg: number, phase: Phase): { dx: number; dy: number } {
  if (phase === "start") return { dx: 0, dy: 0 };
  const a = (angleDeg * Math.PI) / 180;
  return { dx: Math.round(RADIAL.ring * Math.sin(a)), dy: Math.round(-RADIAL.ring * Math.cos(a)) };
}

export function bubbleSize(phase: Phase, isActive: boolean): number {
  return phase === "start" ? RADIAL.start : isActive ? RADIAL.active : RADIAL.bubble;
}

/** The native glass: one disc, grown from a dot in the centre when the menu opens. */
export function discShape(phase: Phase): Shape {
  const c = RADIAL.canvas / 2;
  const d = phase === "start" ? RADIAL.start : RADIAL.disc;
  return { x: c - d / 2, y: c - d / 2, w: d, h: d, r: d / 2 };
}

/** Width of each feature's sector in degrees (360 / features). */
export const sectorSpan = (count: number) => 360 / count;

/**
 * The sector under a point, given as an offset from the centre (screen axes, y down), for features centred at
 * 0, span, 2·span… degrees clockwise from the top. Null inside the dead zone.
 */
export function sectorAt(dx: number, dy: number, count: number): number | null {
  if (Math.hypot(dx, dy) < RADIAL.deadZone) return null;
  const deg = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
  return Math.round(deg / sectorSpan(count)) % count;
}

/** Rotate from `from` to the sector angle `to` the short way (keeps the arc from spinning backwards). */
export function nearestRotation(from: number, to: number): number {
  const delta = ((((to - from) % 360) + 540) % 360) - 180;
  return from + delta;
}
