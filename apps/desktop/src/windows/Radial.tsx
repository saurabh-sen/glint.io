import { useCallback, useEffect, useState, type ReactElement } from "react";
import { EVENTS, glass, notes, on, send, win } from "../bridge/tauri";
import { feedback } from "../app/services";
import {
  BOUNCE,
  OPEN_S,
  RADIAL,
  bubbleOffset,
  bubbleSize,
  discShape,
  nearestRotation,
  sectorAt,
  sectorSpan,
  type Phase,
} from "../core/radialLayout";

interface Item {
  id: "glint" | "dictation" | "notes";
  label: string;
  enabled: boolean;
  /** position around the ring, degrees (0 = top, clockwise) */
  angle: number;
  icon: ReactElement;
}

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const ITEMS: Item[] = [
  {
    id: "glint",
    label: "Glint",
    enabled: true,
    angle: 0,
    icon: (
      <svg viewBox="0 0 24 24" width={RADIAL.icon + 1} height={RADIAL.icon + 1} aria-hidden>
        <path d="M12 2.5 14.1 9.9 21.5 12l-7.4 2.1L12 21.5l-2.1-7.4L2.5 12l7.4-2.1Z" fill="currentColor" />
      </svg>
    ),
  },
  {
    id: "notes",
    label: "Notes",
    enabled: true,
    angle: 120,
    icon: (
      <svg viewBox="0 0 24 24" width={RADIAL.icon} height={RADIAL.icon} aria-hidden>
        <path {...stroke} d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4" />
      </svg>
    ),
  },
  {
    id: "dictation",
    label: "Dictation",
    enabled: true,
    angle: 240,
    icon: (
      <svg viewBox="0 0 24 24" width={RADIAL.icon} height={RADIAL.icon} aria-hidden>
        <rect {...stroke} x="9" y="3" width="6" height="11" rx="3" />
        <path {...stroke} d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
      </svg>
    ),
  },
];

const SPAN = sectorSpan(ITEMS.length);
const C = RADIAL.canvas / 2;

/** An arc of the sector ring centred on the top, `half` degrees each side, with a small gap at the ends. */
function arcPath(r: number, half: number): string {
  const p = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${(C + r * Math.sin(a)).toFixed(2)} ${(C - r * Math.cos(a)).toFixed(2)}`;
  };
  return `M ${p(-half)} A ${r} ${r} 0 0 1 ${p(half)}`;
}
const SECTOR_ARC = arcPath(RADIAL.arc, SPAN / 2 - 7);

export function RadialWindow() {
  const [active, setActive] = useState(0);
  const [phase, setPhase] = useState<Phase>("start");
  const [shake, setShake] = useState<string | null>(null);
  const [hasGlass, setHasGlass] = useState(false);
  const [rot, setRot] = useState(0); // the glow arc's rotation, accumulated so it always turns the short way
  useEffect(() => setRot((r) => nearestRotation(r, ITEMS[active].angle)), [active]);

  useEffect(() => {
    void glass.available().then(setHasGlass).catch(() => setHasGlass(false));
  }, []);

  // Open: collapse everything to a dot in the centre, then burst out on the next frame.
  useEffect(
    () =>
      on(EVENTS.radialOpen, () => {
        setActive(0);
        setRot(0);
        setPhase("start");
        void glass.setShapes("radial", { shapes: [discShape("start")], duration: 0, curve: BOUNCE, spacing: 0 }).catch(() => {});
        // Burst out on the next frame. A window that was just un-hidden can hold back requestAnimationFrame,
        // which left the bubbles invisible (the menu "open" but blank); a timer backs it up.
        let done = false;
        const go = () => {
          if (done) return;
          done = true;
          setPhase("open");
        };
        requestAnimationFrame(() => requestAnimationFrame(go));
        setTimeout(go, 50);
        feedback("open");
      }),
    [],
  );

  // The glass disc grows out of the centre with the same bounce as the wells (it doesn't change on hover).
  useEffect(() => {
    if (phase !== "open") return;
    const disc = { shapes: [discShape("open")], curve: BOUNCE, spacing: 0 };
    void glass.setShapes("radial", { ...disc, duration: OPEN_S }).catch(() => {});
    // macOS leaves part of the glass at the size the animation started from (a small dot in the centre);
    // setting the final frame again once the burst has played clears it.
    const settle = setTimeout(() => void glass.setShapes("radial", { ...disc, duration: 0 }).catch(() => {}), OPEN_S * 1000 + 60);
    return () => clearTimeout(settle);
  }, [phase]);

  const close = useCallback(() => {
    setPhase("start");
    void win.hide("radial").catch(() => {});
  }, []);

  const choose = useCallback(
    async (i: number) => {
      const item = ITEMS[i];
      if (!item.enabled) {
        setShake(item.id);
        setTimeout(() => setShake(null), 360);
        return;
      }
      feedback("select");
      if (item.id === "glint") await win.showPill().catch(() => {});
      else if (item.id === "dictation") {
        // Speak into the pill: it opens already listening.
        await win.showPill().catch(() => {});
        await send(EVENTS.dictate);
      } else if (item.id === "notes") {
        await win.hide("radial").catch(() => {});
        await notes.create().catch(() => {});
      }
      setPhase("start");
    },
    [],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") setActive((a) => (a + 1) % ITEMS.length);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") setActive((a) => (a + ITEMS.length - 1) % ITEMS.length);
      else if (e.key === "Enter") void choose(active);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, choose, close]);

  const current = ITEMS[active];
  return (
    <div
      className={`radial-wrap ${hasGlass ? "has-glass" : ""} phase-${phase}`}
      // The whole circle is split into one sector per feature: hovering or clicking anywhere in a sector picks it.
      onMouseMove={(e) => {
        const i = sectorAt(e.clientX - C, e.clientY - C, ITEMS.length);
        if (i !== null && i !== active) setActive(i);
      }}
      onClick={(e) => {
        const i = sectorAt(e.clientX - C, e.clientY - C, ITEMS.length);
        if (i !== null) void choose(i);
      }}
    >
      <div className="radial-disc" aria-hidden />
      <svg className="sector-ring" viewBox={`0 0 ${RADIAL.canvas} ${RADIAL.canvas}`} aria-hidden>
        {ITEMS.map((it) => (
          <path key={it.id} className="sector-track" d={SECTOR_ARC} transform={`rotate(${it.angle} ${C} ${C})`} />
        ))}
        {/* The hovered item's arc: cyan, with a yellow highlight running along it. */}
        <g className={`sector-glow ${current.enabled ? "" : "muted"}`} style={{ transform: `rotate(${rot}deg)` }}>
          <path className="arc-base" d={SECTOR_ARC} />
          <path className="arc-run" d={SECTOR_ARC} pathLength={100} />
        </g>
      </svg>
      <div className="radial-hub" aria-live="polite">
        <span className="hub-label">{current.label}</span>
        {!current.enabled && <span className="hub-soon">soon</span>}
      </div>
      {ITEMS.map((it, i) => {
        const { dx, dy } = bubbleOffset(it.angle, phase);
        const size = bubbleSize(phase, i === active);
        return (
          <button
            key={it.id}
            className={`rb ${i === active ? "active" : ""} ${it.enabled ? "" : "disabled"} ${shake === it.id ? "shake" : ""}`}
            style={{ "--dx": `${dx}px`, "--dy": `${dy}px`, "--size": `${size}px` } as React.CSSProperties}
            onFocus={() => setActive(i)}
            tabIndex={i === active ? 0 : -1}
            aria-label={it.enabled ? it.label : `${it.label} (coming soon)`}
            aria-disabled={!it.enabled}
          >
            {it.icon}
          </button>
        );
      })}
    </div>
  );
}
