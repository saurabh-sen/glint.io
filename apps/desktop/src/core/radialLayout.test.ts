import { describe, expect, it } from "vitest";
import { RADIAL, bubbleOffset, discShape, nearestRotation, sectorAt, sectorSpan } from "./radialLayout";

describe("radial layout", () => {
  it("places bubbles on the ring, clockwise from the top", () => {
    expect(bubbleOffset(0, "open")).toEqual({ dx: 0, dy: -RADIAL.ring });
    expect(bubbleOffset(90, "open")).toEqual({ dx: RADIAL.ring, dy: -0 });
    expect(bubbleOffset(120, "start")).toEqual({ dx: 0, dy: 0 });
  });
  it("the glass is one disc, grown from a dot in the centre", () => {
    expect(discShape("start")).toEqual({ x: 134, y: 134, w: 12, h: 12, r: 6 });
    expect(discShape("open")).toEqual({ x: 28, y: 28, w: 224, h: 224, r: 112 });
  });
  it("the disc holds every bubble and the arc, and fits the window with room for its glow", () => {
    const disc = RADIAL.disc / 2;
    expect(RADIAL.ring + RADIAL.active / 2).toBeLessThan(disc);
    expect(RADIAL.arc).toBeLessThan(disc);
    expect(RADIAL.canvas / 2 - disc).toBeGreaterThanOrEqual(20);
  });
  it("splits the circle into equal sectors, one per feature", () => {
    expect(sectorSpan(3)).toBe(120);
    expect(sectorAt(0, -60, 3)).toBe(0); // straight up
    expect(sectorAt(50, -50, 3)).toBe(0); // 45°, still the top sector (−60°…60°)
    expect(sectorAt(60, 10, 3)).toBe(1); // ~100°
    expect(sectorAt(0, 60, 3)).toBe(2); // 180° is the boundary; rounds to the next sector
    expect(sectorAt(-60, -10, 3)).toBe(2); // ~280°
    expect(sectorAt(3, 4, 3)).toBeNull(); // the centre
  });
  it("turns the arc the short way round", () => {
    expect(nearestRotation(0, 240)).toBe(-120);
    expect(nearestRotation(-120, 120)).toBe(-240);
    expect(nearestRotation(240, 0)).toBe(360);
  });
});
