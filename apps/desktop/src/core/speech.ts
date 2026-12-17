/**
 * Speech to text (Apple's on-device recognizer, driven from Rust: src-tauri/src/speech.rs). Pure helpers here;
 * the React side is `app/useDictation.ts`.
 */

/** `preparing`: still starting, e.g. macOS is downloading the language model (text says what). */
export type SpeechKind = "partial" | "final" | "level" | "error" | "stopped" | "preparing";

/** Payload of `glint://speech`. */
export interface SpeechEvent {
  session: number;
  /** Window label that started the session. */
  owner: string;
  kind: SpeechKind;
  text: string;
  /** Mic level 0..1 (only on `level`). */
  level: number;
}

export type SpeechErrorCode = "mic-denied" | "speech-denied" | "no-on-device" | "unavailable" | "failed";
export interface SpeechError {
  code: SpeechErrorCode;
  message: string;
}

/**
 * Which session a window should follow, given an incoming event. Ids only increase, so anything at or below the
 * last session that ended is a late event from it and is ignored. While starting, the first new id is adopted.
 */
export function followSession(s: { current: number | null; lastEnded: number; starting: boolean }, incoming: number): number | null {
  if (incoming <= s.lastEnded) return null;
  if (s.current === null) return s.starting ? incoming : null;
  return incoming === s.current ? incoming : null;
}

/** Stop by itself once the user has said something and then paused this long. */
export const SILENCE_STOP_MS = 2500;
/** Give up if nothing at all was said for this long. */
export const NO_SPEECH_STOP_MS = 8000;

export function shouldAutoStop(s: { startedAt: number; lastChangeAt: number | null; text: string; now: number }): boolean {
  if (s.text.trim() && s.lastChangeAt !== null) return s.now - s.lastChangeAt >= SILENCE_STOP_MS;
  return s.now - s.startedAt >= NO_SPEECH_STOP_MS;
}

/**
 * Text to insert so the dictation reads naturally after what is already there: a space between words, none after
 * a newline or an opening bracket, and a capital letter at the start of a sentence.
 */
export function joinDictation(before: string, spoken: string): string {
  const said = spoken.trim();
  if (!said) return "";
  const prev = before.replace(/[ \t]+$/, "");
  if (!prev || /\n$/.test(before)) return capitalise(said);
  const startOfSentence = /[.!?]$/.test(prev);
  const glue = /[\s([{"“‘]$/.test(before) ? "" : " ";
  return glue + (startOfSentence ? capitalise(said) : said);
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Turn whatever `invoke` threw into a SpeechError. */
export function toSpeechError(e: unknown): SpeechError {
  if (e && typeof e === "object" && "code" in e && "message" in e) return e as SpeechError;
  return { code: "failed", message: typeof e === "string" ? e : e instanceof Error ? e.message : "Speech to text failed." };
}

/** The privacy pane that fixes an error, if any. */
export function speechErrorPane(code: SpeechErrorCode): "microphone" | "speech_recognition" | null {
  return code === "mic-denied" ? "microphone" : code === "speech-denied" ? "speech_recognition" : null;
}
