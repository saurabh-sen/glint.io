import { useEffect, useRef, useState } from "react";
import { EVENTS, on, win } from "../bridge/tauri";

/**
 * The companion cursor (window `cursor`): Glint's own pointer gliding to the element it is about to click or type
 * into. The window is a click-through panel covering the screen Glint acts on; Rust places it and sends a cue
 * before every action, then waits for the glide (ui.rs → GLIDE_MS) before acting.
 */
export interface Cue {
  kind: "click" | "type" | "key";
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  label: string;
}

/** Glide time; Rust waits a little longer before it acts. */
export const GLIDE_MS = 480;
/** Hide after this long without a new cue. */
export const IDLE_HIDE_MS = 2_500;

export function CursorWindow() {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const [cue, setCue] = useState<Cue | null>(null);
  const [ripple, setRipple] = useState(0);
  const [gliding, setGliding] = useState(false);
  const shown = useRef(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    const clear = () => timers.current.splice(0).forEach(clearTimeout);
    const off = on<Cue>(EVENTS.cursor, (c) => {
      clear();
      setCue(c);
      if (!shown.current) {
        // Appear at the user's pointer, then glide from there (next frame, so the transition runs).
        shown.current = true;
        setGliding(false);
        setPos({ x: c.fromX, y: c.fromY });
        requestAnimationFrame(() => requestAnimationFrame(() => (setGliding(true), setPos({ x: c.x, y: c.y }))));
      } else {
        setGliding(true);
        setPos({ x: c.x, y: c.y });
      }
      if (c.kind === "click") timers.current.push(setTimeout(() => setRipple((n) => n + 1), GLIDE_MS));
      timers.current.push(
        setTimeout(() => {
          shown.current = false;
          setPos(null);
          setCue(null);
          void win.hide("cursor").catch(() => {});
        }, IDLE_HIDE_MS),
      );
    });
    return () => {
      clear();
      off();
    };
  }, []);

  if (!pos || !cue) return null;
  return (
    <div className={`companion${gliding ? " gliding" : ""}`} style={{ transform: `translate(${pos.x}px, ${pos.y}px)` }}>
      {ripple > 0 && cue.kind === "click" && <span key={ripple} className="companion-ripple" />}
      <svg className="companion-arrow" width="26" height="30" viewBox="0 0 26 30" aria-hidden>
        <defs>
          <linearGradient id="glint-cursor" x1="0" y1="0" x2="1" y2="1">
            {/* Glint's two brand colours (packages/design): cyan, warming to yellow at the tail. */}
            <stop offset="0.25" stopColor="#24c8db" />
            <stop offset="1" stopColor="#ffd97a" />
          </linearGradient>
        </defs>
        <path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13.2 17 L21.5 17 Z" fill="url(#glint-cursor)" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
      </svg>
      <span className={`companion-label kind-${cue.kind}`}>
        {cue.kind === "type" ? (
          <>
            Typing<span className="companion-dots" />
          </>
        ) : cue.kind === "key" ? (
          <kbd>{cue.label}</kbd>
        ) : (
          cue.label || "Click"
        )}
      </span>
    </div>
  );
}
