"use client";

import { useEffect, useState } from "react";

/**
 * The hero: a Mac screen running the real Glint flow, drawn with the desktop app's own look (apps/desktop/src/styles.css:
 * the black notch island with its glow, the ink chat pill, the cyan/yellow companion cursor). Loops:
 *   1. the pill opens and the request is typed;
 *   2. Glint's cursor glides to Reply, clicks, glides into the body and types the reply;
 *   3. the notch opens amber: "Click Send in Mail?" with Confirm / Skip.
 * With reduced motion it shows the last frame and doesn't animate.
 */

const PROMPT = "reply to Priya that I'll join at 11";
const REPLY = "Hi Priya, I'll join at 11. See you then!";

type Stage = "pill" | "toReply" | "click" | "toBody" | "typing" | "ask";

/** [stage, ms it lasts] */
const TIMELINE: [Stage, number][] = [
  ["pill", 2600],
  ["toReply", 700],
  ["click", 500],
  ["toBody", 700],
  ["typing", 2600],
  ["ask", 3400],
];

export function ProductScene() {
  const [stage, setStage] = useState<Stage>("ask");
  const [typedPrompt, setTypedPrompt] = useState(PROMPT);
  const [typedReply, setTypedReply] = useState(REPLY);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let alive = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const typeOut = (text: string, ms: number, set: (s: string) => void) => {
      set("");
      const step = ms / text.length;
      for (let i = 1; i <= text.length; i++) timers.push(setTimeout(() => alive && set(text.slice(0, i)), step * i));
    };
    const run = () => {
      let at = 0;
      for (const [s, ms] of TIMELINE) {
        timers.push(
          setTimeout(() => {
            if (!alive) return;
            setStage(s);
            if (s === "pill") {
              setTypedReply("");
              typeOut(PROMPT, 1700, setTypedPrompt);
            }
            if (s === "typing") typeOut(REPLY, 2200, setTypedReply);
          }, at),
        );
        at += ms;
      }
      timers.push(setTimeout(() => alive && run(), at));
    };
    run();
    return () => {
      alive = false;
      timers.forEach(clearTimeout);
    };
  }, []);

  const composing = stage === "click" || stage === "toBody" || stage === "typing" || stage === "ask";
  const cursorAt = stage === "pill" ? "pill" : stage === "toReply" || stage === "click" ? "reply" : "body";
  const notchOpen = stage === "ask";

  return (
    <div className="ps-frame">
    <figure className="ps-screen" aria-label="Glint replying to an email in Mail: its own cursor types the reply, then the notch asks before sending">
      {/* menu bar */}
      <div className="ps-menubar" aria-hidden>
        <b>Mail</b>
        <span>File</span>
        <span>Edit</span>
        <span>View</span>
        <span>Message</span>
        <span className="ps-spacer" />
        <span>Wed 14:02</span>
      </div>

      {/* the notch island */}
      <div className={`ps-island ${notchOpen ? "open mood-attention" : stage === "pill" ? "mood-idle" : "mood-working"}`} aria-hidden={!notchOpen}>
        <div className="ps-island-glow" />
        <div className="ps-island-body">
          {notchOpen ? (
            <div className="ps-island-panel">
              <div className="ps-sec">
                Needs you <span className="ps-count"><i className="ps-dot amber" /> 1</span>
              </div>
              <div className="ps-trow">
                <i className="ps-bang">!</i>
                <div className="ps-tmain">
                  <div className="ps-t">Click &ldquo;Send&rdquo; in Mail?</div>
                  <div className="ps-s">reply to Priya that I&apos;ll join at 11</div>
                </div>
                <span className="ps-btn">Skip</span>
                <span className="ps-btn primary">Confirm</span>
              </div>
              <div className="ps-sec ps-sec-gap">Done</div>
              <div className="ps-trow">
                <i className="ps-dot green" />
                <div className="ps-tmain">
                  <div className="ps-t">Opened YouTube in Brave</div>
                  <div className="ps-s">Replayed 3 saved steps · no model calls</div>
                </div>
                <span className="ps-meta">took 2s</span>
              </div>
            </div>
          ) : (
            <div className="ps-island-compact">{stage === "pill" ? "" : <span className="ps-working">Working…</span>}</div>
          )}
        </div>
      </div>

      {/* Mail window */}
      <div className="ps-window" aria-hidden>
        <div className="ps-titlebar">
          <span className="ps-lights">
            <i />
            <i />
            <i />
          </span>
          <span className="ps-wtitle">Inbox</span>
          <span className={`ps-reply ${cursorAt === "reply" ? "hover" : ""}`}>↩ Reply</span>
        </div>
        <div className="ps-mail">
          <div className="ps-from">
            <span className="ps-avatar">P</span>
            <div>
              <b>Priya Raman</b>
              <span>Standup moved: can you join at 11?</span>
            </div>
          </div>
          {composing && (
            <div className="ps-compose">
              <div className="ps-field">
                <span>To:</span> Priya Raman
              </div>
              <div className="ps-field">
                <span>Subject:</span> Re: Standup moved
              </div>
              <div className="ps-body">
                {typedReply}
                {stage === "typing" && <span className="ps-caret" />}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* the chat pill */}
      <div className={`ps-pill ${stage === "pill" ? "" : "gone"}`} aria-hidden>
        <span className="ps-pill-logo" />
        <span className="ps-pill-text">
          {typedPrompt}
          {stage === "pill" && <span className="ps-caret" />}
        </span>
        <span className="ps-pill-mic">
          <svg viewBox="0 0 24 24" width="13" height="13">
            <path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3Zm-6 9a6 6 0 0 0 12 0M12 18v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </span>
        <span className="ps-pill-hint">
          <kbd>↩</kbd> run <kbd>Esc</kbd> close
        </span>
      </div>

      {/* Glint's own cursor */}
      <div className={`ps-cursor at-${cursorAt} ${stage === "pill" ? "hidden" : ""}`} aria-hidden>
        {stage === "click" && <span className="ps-ripple" />}
        <svg width="22" height="26" viewBox="0 0 26 30">
          <defs>
            <linearGradient id="ps-cursor-grad" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0.25" stopColor="#24c8db" />
              <stop offset="1" stopColor="#ffd97a" />
            </linearGradient>
          </defs>
          <path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13.2 17 L21.5 17 Z" fill="url(#ps-cursor-grad)" stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
        </svg>
        {(stage === "typing" || stage === "click") && <span className="ps-cursor-label">{stage === "typing" ? "Typing…" : "Reply"}</span>}
      </div>
      <figcaption className="sr-only">
        You press ⌥Space and ask Glint to reply to Priya. Glint&apos;s cursor clicks Reply in Mail and types the reply; the notch then asks before it
        clicks Send.
      </figcaption>
    </figure>
    </div>
  );
}

/** The radial menu as the app draws it: one dark glass disc, three glass beads, the cyan arc with a running yellow highlight. */
export function RadialDisc() {
  return (
    <div className="ps-radial" aria-hidden>
      <svg className="ps-radial-ring" viewBox="0 0 200 200">
        <path className="ps-arc-track" d="M 30 100 A 70 70 0 1 1 170 100" />
        <path className="ps-arc-base" d="M 44 62 A 70 70 0 0 1 156 62" />
        <path className="ps-arc-run" d="M 44 62 A 70 70 0 0 1 156 62" pathLength={100} />
      </svg>
      <div className="ps-disc">
        <span className="ps-bead active" style={{ transform: "translate(0, -40px)" }}>
          <svg viewBox="0 0 24 24" width="16" height="16">
            <path d="M12 2.5 14 10l7.5 2-7.5 2-2 7.5-2-7.5L2.5 12 10 10Z" fill="#ffd97a" />
          </svg>
        </span>
        <span className="ps-bead" style={{ transform: "translate(-34px, 20px)" }}>
          <svg viewBox="0 0 24 24" width="14" height="14">
            <path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3Zm-6 9a6 6 0 0 0 12 0M12 18v3" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </span>
        <span className="ps-bead" style={{ transform: "translate(34px, 20px)" }}>
          <svg viewBox="0 0 24 24" width="14" height="14">
            <path d="m4 20 4-1 11-11-3-3L5 16Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
          </svg>
        </span>
        <span className="ps-hub">Glint</span>
      </div>
    </div>
  );
}

/** The notch's four moods, as dots with the app's glow colours. */
export function NotchMoods() {
  const moods = [
    { c: "cyan", t: "Working" },
    { c: "amber", t: "Needs you" },
    { c: "green", t: "Done" },
    { c: "red", t: "Couldn't" },
  ];
  return (
    <ul className="ps-moods">
      {moods.map((m) => (
        <li key={m.t}>
          <span className={`ps-mood-notch ${m.c}`} aria-hidden />
          {m.t}
        </li>
      ))}
    </ul>
  );
}
