import { useCallback, useEffect, useRef, useState } from "react";
import { EVENTS, currentLabel, on, speech } from "../bridge/tauri";
import { followSession, shouldAutoStop, toSpeechError, type SpeechError, type SpeechEvent } from "../core/speech";

export type DictationState = "idle" | "starting" | "listening" | "stopping";

export interface DictationHandlers {
  /** Text heard so far in this session (replaces the previous partial). */
  onPartial?: (text: string) => void;
  /** The session is over; `text` is what was said ("" if nothing). */
  onFinal?: (text: string) => void;
  /** Cancelled or failed: drop any partial text that was shown. */
  onDiscard?: () => void;
}

/**
 * Dictation for the current window: start/stop the on-device recognizer and follow its events. Stops by itself
 * after a pause (or when nothing is said). One session at a time across Glint; starting here cancels any other.
 */
export function useDictation(handlers: DictationHandlers) {
  const [state, setState] = useState<DictationState>("idle");
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<SpeechError | null>(null);
  /** What's happening while starting ("Downloading the speech model…"), if anything. */
  const [notice, setNotice] = useState<string | null>(null);
  const h = useRef(handlers);
  h.current = handlers;
  const stateRef = useRef<DictationState>("idle");
  const session = useRef<number | null>(null);
  /** Highest session id that has ended here; its late events are ignored. */
  const lastEnded = useRef(0);
  const timing = useRef({ startedAt: 0, lastChangeAt: null as number | null, text: "" });

  const set = (s: DictationState) => {
    stateRef.current = s;
    setState(s);
  };

  const end = useCallback(() => {
    if (session.current !== null) lastEnded.current = Math.max(lastEnded.current, session.current);
    session.current = null;
    setLevel(0);
    setNotice(null);
    set("idle");
  }, []);

  useEffect(() => {
    const me = currentLabel();
    return on<SpeechEvent>(EVENTS.speech, (e) => {
      if (e.owner !== me) return;
      // Events can beat `speech.start()`'s reply: adopt the session while starting; drop late ones from old sessions.
      const s = followSession({ current: session.current, lastEnded: lastEnded.current, starting: stateRef.current === "starting" }, e.session);
      if (s === null) return;
      session.current = s;
      switch (e.kind) {
        case "preparing":
          setNotice(e.text);
          break;
        case "level":
          setLevel(e.level);
          break;
        case "partial":
          if (e.text !== timing.current.text) timing.current = { ...timing.current, text: e.text, lastChangeAt: Date.now() };
          if (stateRef.current === "starting") set("listening");
          setNotice(null);
          h.current.onPartial?.(e.text);
          break;
        case "final":
          end();
          h.current.onFinal?.(e.text);
          break;
        case "error":
          end();
          setError({ code: "failed", message: e.text });
          h.current.onDiscard?.();
          break;
        case "stopped":
          end();
          h.current.onDiscard?.();
          break;
      }
    });
  }, [end]);

  const stop = useCallback(() => {
    if (stateRef.current !== "listening" && stateRef.current !== "starting") return;
    set("stopping");
    void speech.stop().catch(() => end());
  }, [end]);

  const start = useCallback(async () => {
    if (stateRef.current !== "idle") return;
    setError(null);
    session.current = null;
    timing.current = { startedAt: Date.now(), lastChangeAt: null, text: "" };
    set("starting");
    try {
      const id = await speech.start();
      // Re-read: the user may have cancelled (or an event moved us on) while the mic was starting.
      const now = stateRef.current as DictationState;
      if (now === "idle") {
        lastEnded.current = Math.max(lastEnded.current, id);
        return void speech.cancel().catch(() => {});
      }
      session.current ??= id;
      setNotice(null);
      if (now === "starting") set("listening");
    } catch (e) {
      end();
      setError(toSpeechError(e));
    }
  }, [end]);

  const cancel = useCallback(() => {
    if (stateRef.current === "idle") return;
    void speech.cancel().catch(() => {});
    end();
    h.current.onDiscard?.();
  }, [end]);

  const toggle = useCallback(() => (stateRef.current === "idle" ? void start() : stop()), [start, stop]);

  // Stop after a pause once something was said, or give up if nothing was.
  useEffect(() => {
    if (state !== "listening") return;
    const id = setInterval(() => {
      if (shouldAutoStop({ ...timing.current, now: Date.now() })) stop();
    }, 250);
    return () => clearInterval(id);
  }, [state, stop]);

  return { state, level, error, notice, clearError: () => setError(null), start, stop, cancel, toggle, active: state !== "idle" };
}
