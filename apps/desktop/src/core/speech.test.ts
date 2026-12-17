import { describe, expect, it } from "vitest";
import { NO_SPEECH_STOP_MS, followSession, SILENCE_STOP_MS, joinDictation, shouldAutoStop, speechErrorPane, toSpeechError } from "./speech";

describe("shouldAutoStop", () => {
  it("waits for a pause after speech", () => {
    const base = { startedAt: 0, text: "hello", lastChangeAt: 1000 };
    expect(shouldAutoStop({ ...base, now: 1000 + SILENCE_STOP_MS - 1 })).toBe(false);
    expect(shouldAutoStop({ ...base, now: 1000 + SILENCE_STOP_MS })).toBe(true);
  });
  it("gives up when nothing is said", () => {
    expect(shouldAutoStop({ startedAt: 0, text: "", lastChangeAt: null, now: NO_SPEECH_STOP_MS - 1 })).toBe(false);
    expect(shouldAutoStop({ startedAt: 0, text: "  ", lastChangeAt: 10, now: NO_SPEECH_STOP_MS })).toBe(true);
  });
});

describe("joinDictation", () => {
  it("capitalises at the start and after a sentence", () => {
    expect(joinDictation("", "buy milk")).toBe("Buy milk");
    expect(joinDictation("Done.", "next thing")).toBe(" Next thing");
    expect(joinDictation("list:\n", "eggs")).toBe("Eggs");
  });
  it("adds one space between words, none after a bracket or space", () => {
    expect(joinDictation("buy", "milk")).toBe(" milk");
    expect(joinDictation("buy ", "milk")).toBe("milk");
    expect(joinDictation("(", "note")).toBe("note");
  });
  it("ignores empty speech", () => {
    expect(joinDictation("abc", "   ")).toBe("");
  });
});

describe("errors", () => {
  it("keeps structured errors and wraps others", () => {
    expect(toSpeechError({ code: "mic-denied", message: "no" })).toEqual({ code: "mic-denied", message: "no" });
    expect(toSpeechError("boom")).toEqual({ code: "failed", message: "boom" });
  });
  it("maps permission errors to their pane", () => {
    expect(speechErrorPane("mic-denied")).toBe("microphone");
    expect(speechErrorPane("speech-denied")).toBe("speech_recognition");
    expect(speechErrorPane("no-on-device")).toBeNull();
  });
});

describe("followSession", () => {
  it("adopts the first new session while starting", () => {
    expect(followSession({ current: null, lastEnded: 0, starting: true }, 3)).toBe(3);
    expect(followSession({ current: null, lastEnded: 0, starting: false }, 3)).toBeNull();
  });
  it("ignores late events from a session that already ended", () => {
    expect(followSession({ current: null, lastEnded: 4, starting: true }, 4)).toBeNull();
    expect(followSession({ current: 5, lastEnded: 4, starting: false }, 4)).toBeNull();
  });
  it("follows only the current session", () => {
    expect(followSession({ current: 5, lastEnded: 4, starting: false }, 5)).toBe(5);
    expect(followSession({ current: 5, lastEnded: 4, starting: false }, 6)).toBeNull();
  });
});
