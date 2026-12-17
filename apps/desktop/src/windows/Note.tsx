import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { NOTE_COLORS, currentLabel, isTauri, noteIdFromLabel, notes, openPrivacyPane, type Note, type NoteColor } from "../bridge/tauri";
import { useDictation } from "../app/useDictation";
import { MicButton } from "../app/MicButton";
import { joinDictation, speechErrorPane } from "../core/speech";

/** Typing is saved this long after the last key (and on blur / close). */
const SAVE_MS = 300;

const COLOR_NAMES: Record<NoteColor, string> = { yellow: "Yellow", pink: "Pink", blue: "Blue", green: "Green", purple: "Purple", gray: "Gray" };

/** One sticky note window (`note-<id>`). The note itself lives in Rust (src-tauri/src/notes.rs). */
export function NoteWindow() {
  const id = noteIdFromLabel(currentLabel()) ?? "";
  const [note, setNote] = useState<Note | null>(null);
  const [missing, setMissing] = useState(false);
  const [text, setText] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!isTauri()) {
      // Browser preview (#note-demo).
      setNote({ id, text: "", color: "yellow", pinned: false, x: 0, y: 0, w: 260, h: 240, createdAt: 0, updatedAt: 0 });
      return;
    }
    void notes
      .get(id)
      .then((n) => {
        if (!n) return setMissing(true);
        setNote(n);
        setText(n.text);
        if (!n.text) setTimeout(() => area.current?.focus(), 50);
      })
      .catch(() => setMissing(true));
  }, [id]);

  const flush = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    if (isTauri()) void notes.update(id, { text: textRef.current }).catch(() => {});
  }, [id]);

  const edit = (next: string) => {
    setText(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, SAVE_MS);
  };

  useEffect(() => {
    window.addEventListener("blur", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("blur", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [flush]);

  const patch = (p: Partial<Pick<Note, "color" | "pinned">>) => {
    setNote((n) => (n ? { ...n, ...p } : n));
    if (isTauri()) void notes.update(id, p).catch(() => {});
  };

  /* ---- dictation into the note, at the caret ---- */
  const spoken = useRef<{ from: number; len: number } | null>(null);
  const putSpoken = (said: string, done: boolean) => {
    const el = area.current;
    const cur = textRef.current;
    const at = (spoken.current ??= { from: el?.selectionEnd ?? cur.length, len: 0 });
    const insert = said ? joinDictation(cur.slice(0, at.from), said) : "";
    const next = cur.slice(0, at.from) + insert + cur.slice(at.from + at.len);
    at.len = insert.length;
    textRef.current = next;
    edit(next);
    if (done) {
      spoken.current = null;
      const caret = at.from + insert.length;
      requestAnimationFrame(() => {
        el?.focus();
        el?.setSelectionRange(caret, caret);
      });
    }
  };
  const dictation = useDictation({
    onPartial: (t) => putSpoken(t, false),
    onFinal: (t) => putSpoken(t, true),
    onDiscard: () => putSpoken("", true),
  });

  const remove = async () => {
    if (textRef.current.trim() && !confirmDelete) {
      setConfirmDelete(true);
      setTimeout(() => setConfirmDelete(false), 3000);
      return;
    }
    dictation.cancel();
    if (saveTimer.current) clearTimeout(saveTimer.current);
    await notes.remove(id).catch(() => {});
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dictation.active) {
        e.preventDefault();
        dictation.cancel();
      } else if (e.key === "Enter" && dictation.active) {
        e.preventDefault();
        dictation.stop();
      } else if (e.metaKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        void notes.create().catch(() => {});
      } else if (e.metaKey && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        dictation.toggle();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dictation]);

  if (missing) return <div className="note gone">This note was deleted.</div>;
  if (!note) return null;

  return (
    <div className={`note c-${note.color} ${note.pinned ? "pinned" : ""} ${dictation.active ? "dictating" : ""}`}>
      <header className="note-bar" data-tauri-drag-region>
        <div className="note-colors">
          {NOTE_COLORS.map((c) => (
            <button
              key={c}
              className={`swatch c-${c} ${c === note.color ? "on" : ""}`}
              title={COLOR_NAMES[c]}
              aria-label={`${COLOR_NAMES[c]} note`}
              onClick={() => patch({ color: c })}
            />
          ))}
        </div>
        <div className="note-tools" data-tauri-drag-region>
          <MicButton className="note-tool" state={dictation.state} level={dictation.level} onClick={dictation.toggle} />
          <button
            className={`note-tool ${note.pinned ? "on" : ""}`}
            title={note.pinned ? "Unpin (stop floating on top)" : "Pin: float above other windows"}
            aria-pressed={note.pinned}
            onClick={() => patch({ pinned: !note.pinned })}
          >
            <svg viewBox="0 0 24 24" width={14} height={14} aria-hidden>
              <path d="M9 3h6l-1 6 4 4H6l4-4-1-6ZM12 13v8" fill={note.pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" />
            </svg>
          </button>
          <button className="note-tool" title="New note (⌘N)" onClick={() => void notes.create().catch(() => {})}>
            <svg viewBox="0 0 24 24" width={14} height={14} aria-hidden>
              <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth={2} strokeLinecap="round" />
            </svg>
          </button>
          <button className={`note-tool del ${confirmDelete ? "confirm" : ""}`} title="Delete note" onClick={() => void remove()}>
            {confirmDelete ? (
              "Delete?"
            ) : (
              <svg viewBox="0 0 24 24" width={14} height={14} aria-hidden>
                <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinejoin="round" />
              </svg>
            )}
          </button>
        </div>
      </header>
      <textarea
        ref={area}
        className="note-text"
        value={text}
        readOnly={dictation.active}
        placeholder="Type a note… or press the mic and speak"
        spellCheck
        onChange={(e) => edit(e.target.value)}
      />
      {(dictation.active || dictation.error) && (
        <div className="note-status">
          {dictation.error ? (
            <>
              {dictation.error.message}{" "}
              {speechErrorPane(dictation.error.code) && (
                <button className="link" onClick={() => void openPrivacyPane(speechErrorPane(dictation.error!.code)!).catch(() => {})}>
                  Open Settings
                </button>
              )}
            </>
          ) : (
            <>
              <span className="rec-dot" /> {dictation.state === "starting" ? (dictation.notice ?? "Starting the mic…") : "Listening · pause to finish · Esc cancels"}
            </>
          )}
        </div>
      )}
      <div
        className="note-resize"
        aria-hidden
        onMouseDown={(e) => {
          e.preventDefault();
          if (isTauri()) void getCurrentWindow().startResizeDragging("SouthEast").catch(() => {});
        }}
      />
    </div>
  );
}
